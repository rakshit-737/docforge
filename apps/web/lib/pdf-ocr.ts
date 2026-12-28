"use client";
/* ============================================================
   pdf-ocr.ts — local-first PDF & handwritten-note text extractor.

   Extracts selectable text directly via pdfjs-dist first (keeping
   reading order and rough indentation for PaceReader). Pages with
   little or no selectable text — scanned documents or handwritten
   PDFs — fall back to client-side Tesseract LSTM OCR staged under
   same-origin /ocr/ (zero external requests, CSP-clean, offline
   after first OCR run).
   ============================================================ */

export interface OcrProgress {
  phase: "opening" | "extracting" | "loading-ocr" | "ocr" | "done";
  message: string;
  page?: number;
  totalPages?: number;
  /** 0–1 overall progress estimate. */
  fraction: number;
}

export interface ExtractPdfOptions {
  forceOcr?: boolean;
  /** 1-based page range string such as "1-3, 5" (empty = all pages). */
  pageRange?: string;
  signal?: AbortSignal;
  onProgress?: (p: OcrProgress) => void;
  /** Longest rendered canvas dimension for OCR (keeps memory bounded). */
  maxOcrDim?: number;
}

export interface ExtractResult {
  text: string;
  pages: number;
  processedPages: number[];
  usedOcr: boolean;
  ocrPages: number[];
  warnings: string[];
}

interface TextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
}

const MIN_TEXT_CHARS_PER_PAGE = 20;
const DEFAULT_MAX_OCR_DIM = 2200;

/** Parse 1-based page specs like "1-3, 5, 8-" into sorted unique 1-based page numbers. */
export function parsePageNumbers(spec: string | undefined, totalPages: number): number[] {
  const clean = (spec ?? "").trim();
  if (!clean) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const out = new Set<number>();
  for (const chunk of clean.split(/[,;]/)) {
    const part = chunk.trim();
    if (!part) continue;
    const m = /^(\d*)\s*(?:[-–]\s*(\d*))?$/.exec(part);
    if (!m) continue;
    const hasDash = /[-–]/.test(part);
    const start = m[1] ? Number(m[1]) : 1;
    const end = hasDash ? (m[2] ? Number(m[2]) : totalPages) : start;
    const lo = Math.max(1, Math.min(start, end));
    const hi = Math.min(totalPages, Math.max(start, end));
    for (let p = lo; p <= hi; p++) out.add(p);
  }
  return [...out].sort((a, b) => a - b);
}

/** Rebuild reading-order lines from positioned pdf.js text runs, preserving
    approximate leading indentation so pseudocode / lists keep nesting. */
export function linesFromPdfItems(items: readonly TextItemLike[]): string[] {
  type Run = { str: string; x: number; y: number; w: number; size: number };
  const runs: Run[] = [];
  for (const it of items) {
    const s = it.str;
    if (!s || !s.trim() || !it.transform) continue;
    const size = Math.hypot(it.transform[0] ?? 12, it.transform[1] ?? 0) || 12;
    runs.push({
      str: s,
      x: it.transform[4] ?? 0,
      y: it.transform[5] ?? 0,
      w: it.width ?? 0,
      size,
    });
  }
  if (!runs.length) return [];
  runs.sort((a, b) => b.y - a.y || a.x - b.x);

  const clusters: Array<{ y: number; size: number; runs: Run[] }> = [];
  for (const r of runs) {
    const cur = clusters[clusters.length - 1];
    if (cur && Math.abs(r.y - cur.y) <= 0.35 * Math.max(r.size, cur.size)) {
      cur.runs.push(r);
      cur.size = Math.max(cur.size, r.size);
    } else {
      clusters.push({ y: r.y, size: r.size, runs: [r] });
    }
  }

  let minX = Number.POSITIVE_INFINITY;
  const rawLines: Array<{ x: number; size: number; text: string }> = [];
  for (const cl of clusters) {
    cl.runs.sort((a, b) => a.x - b.x);
    let endX = Number.NEGATIVE_INFINITY;
    let text = "";
    const first = cl.runs[0];
    if (!first) continue;
    for (const r of cl.runs) {
      if (text && r.x - endX > 0.25 * r.size && !/\s$/.test(text) && !/^\s/.test(r.str)) {
        text += " ";
      }
      text += r.str;
      endX = Math.max(endX, r.x + r.w);
    }
    const trimmed = text.replace(/\s+/g, " ").trim();
    if (!trimmed) continue;
    if (first.x < minX) minX = first.x;
    rawLines.push({ x: first.x, size: cl.size, text: trimmed });
  }
  if (!Number.isFinite(minX)) minX = 0;

  return rawLines.map((ln) => {
    const indentPx = Math.max(0, ln.x - minX);
    const level = Math.floor(indentPx / Math.max(18, ln.size * 2));
    const pad = level > 0 ? "    ".repeat(Math.min(level, 6)) : "";
    return `${pad}${ln.text}`;
  });
}

/** Contrast-stretch grayscale preprocessing: helps Tesseract LSTM read faint
    pencil/pen strokes on off-white, photographed, or lined notebook paper. */
function preprocessCanvasForOcr(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = img.data;
  const hist = new Uint32Array(256);
  const totalPixels = canvas.width * canvas.height;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] ?? 255;
    const g = data[i + 1] ?? 255;
    const b = data[i + 2] ?? 255;
    const lum = Math.min(255, Math.max(0, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
    hist[lum] = (hist[lum] ?? 0) + 1;
    data[i] = lum;
    data[i + 1] = lum;
    data[i + 2] = lum;
  }

  // Stretch between the 1st and 96th luminance percentiles to lift paper noise
  // toward white while deepening handwritten pen/pencil strokes.
  const lowTarget = totalPixels * 0.01;
  const highTarget = totalPixels * 0.96;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v] ?? 0;
    if (acc >= lowTarget) {
      lo = v;
      break;
    }
  }
  acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v] ?? 0;
    if (acc >= highTarget) {
      hi = v;
      break;
    }
  }
  const span = Math.max(32, hi - lo);
  for (let i = 0; i < data.length; i += 4) {
    const lum = data[i] ?? 255;
    const stretched = ((lum - lo) * 255) / span;
    // Mild gamma curve darkens faint handwriting without hard-binarising anti-aliasing.
    const normalized = Math.max(0, Math.min(1, stretched / 255));
    const out = Math.round(normalized ** 1.25 * 255);
    data[i] = out;
    data[i + 1] = out;
    data[i + 2] = out;
    data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error("Cancelled");
    err.name = "AbortError";
    throw err;
  }
}

async function ensurePdfJs() {
  const g = globalThis as unknown as {
    pdfjsLib?: typeof import("pdfjs-dist");
    pdfjsWorker?: { WorkerMessageHandler?: unknown };
  };
  if (g.pdfjsLib) return g.pdfjsLib;
  const pdfjs = await import("pdfjs-dist");
  if (typeof Worker !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  } else {
    const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs")) as unknown as {
      WorkerMessageHandler?: unknown;
    };
    g.pdfjsWorker ??= { WorkerMessageHandler: worker.WorkerMessageHandler };
    pdfjs.GlobalWorkerOptions.workerSrc = "";
  }
  g.pdfjsLib = pdfjs;
  return pdfjs;
}

async function createLocalOcrWorker(onLog?: (status: string, progress: number) => void) {
  const { createWorker, OEM, PSM } = await import("tesseract.js");
  const worker = await createWorker("eng", OEM.LSTM_ONLY, {
    workerPath: "/ocr/worker.min.js",
    corePath: "/ocr",
    langPath: "/ocr",
    workerBlobURL: false,
    gzip: true,
    logger: (m: { status?: string; progress?: number }) => {
      if (m.status && typeof m.progress === "number") onLog?.(m.status, m.progress);
    },
  });
  await worker.setParameters({
    tessedit_pageseg_mode: PSM.AUTO,
    user_defined_dpi: "300",
  });
  return worker;
}

function cleanOcrText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Extract readable text from a PDF (selectable text first, OCR fallback for
    scanned / handwritten pages). Runs 100% locally in the browser. */
export async function extractPdfTextForReading(
  arrayBuffer: ArrayBuffer,
  opts: ExtractPdfOptions = {},
): Promise<ExtractResult> {
  const { forceOcr = false, pageRange, signal, onProgress, maxOcrDim = DEFAULT_MAX_OCR_DIM } = opts;
  throwIfAborted(signal);
  onProgress?.({ phase: "opening", message: "Opening PDF…", fraction: 0.03 });

  const pdfjs = await ensurePdfJs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(arrayBuffer.slice(0)),
    useSystemFonts: true,
  });

  let doc: Awaited<typeof task.promise> | null = null;
  let ocrWorker: Awaited<ReturnType<typeof createLocalOcrWorker>> | null = null;
  let activeLog: ((status: string, progress: number) => void) | null = null;

  try {
    try {
      doc = await task.promise;
    } catch (err) {
      if ((err as { name?: string } | null)?.name === "PasswordException") {
        throw new Error("This PDF is password-protected — remove the password and try again.");
      }
      throw err;
    }

    const totalPages = doc.numPages;
    const targets = parsePageNumbers(pageRange, totalPages);
    if (!targets.length) {
      throw new Error(`No pages match “${pageRange}” (document has ${totalPages} pages).`);
    }

    const pageTexts = new Map<number, string>();
    const needOcr: number[] = [];

    for (let idx = 0; idx < targets.length; idx++) {
      throwIfAborted(signal);
      const pNum = targets[idx] ?? 1;
      onProgress?.({
        phase: "extracting",
        message: `Scanning page ${pNum} of ${totalPages}…`,
        page: pNum,
        totalPages,
        fraction: 0.05 + ((idx + 1) / targets.length) * 0.25,
      });
      const page = await doc.getPage(pNum);
      if (forceOcr) {
        needOcr.push(pNum);
      } else {
        const content = await page.getTextContent();
        const lines = linesFromPdfItems(content.items as TextItemLike[]);
        const joined = lines.join("\n").trim();
        const denseChars = joined.replace(/\s+/g, "").length;
        if (denseChars >= MIN_TEXT_CHARS_PER_PAGE) {
          pageTexts.set(pNum, joined);
        } else {
          needOcr.push(pNum);
        }
      }
      try {
        (page as { cleanup?: () => void }).cleanup?.();
      } catch {
        /* ignore */
      }
    }

    const ocrPages: number[] = [];
    if (needOcr.length > 0) {
      throwIfAborted(signal);
      onProgress?.({
        phase: "loading-ocr",
        message:
          needOcr.length === targets.length
            ? "No selectable text found — loading offline handwriting OCR…"
            : `Loading offline OCR for ${needOcr.length} scanned/handwritten page${needOcr.length === 1 ? "" : "s"}…`,
        fraction: 0.32,
      });

      ocrWorker = await createLocalOcrWorker((status, prog) => activeLog?.(status, prog));

      for (let i = 0; i < needOcr.length; i++) {
        throwIfAborted(signal);
        const pNum = needOcr[i] ?? 1;
        const baseFrac = 0.35 + (i / needOcr.length) * 0.62;
        const stepFrac = 0.62 / needOcr.length;
        activeLog = (status, prog) => {
          if (status !== "recognizing text") return;
          onProgress?.({
            phase: "ocr",
            message: `Reading page ${pNum} (${Math.round(prog * 100)}%) — OCR ${i + 1} of ${needOcr.length}`,
            page: pNum,
            totalPages,
            fraction: baseFrac + prog * stepFrac,
          });
        };
        onProgress?.({
          phase: "ocr",
          message: `Rendering page ${pNum} for OCR (${i + 1} of ${needOcr.length})…`,
          page: pNum,
          totalPages,
          fraction: baseFrac,
        });

        const page = await doc.getPage(pNum);
        const baseVp = page.getViewport({ scale: 1 });
        const maxSide = Math.max(baseVp.width, baseVp.height) || 1;
        const scale = Math.min(2.6, Math.max(1.5, maxOcrDim / maxSide));
        const vp = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
          preprocessCanvasForOcr(canvas);
          const { data } = await ocrWorker.recognize(canvas);
          const cleaned = cleanOcrText(data.text || "");
          if (cleaned) pageTexts.set(pNum, cleaned);
          ocrPages.push(pNum);
        }
        canvas.width = 0;
        canvas.height = 0;
        try {
          (page as { cleanup?: () => void }).cleanup?.();
        } catch {
          /* ignore */
        }
      }
      activeLog = null;
    }

    const parts: string[] = [];
    for (const pNum of targets) {
      const txt = pageTexts.get(pNum);
      if (!txt) continue;
      if (targets.length > 1) parts.push(`--- Page ${pNum} ---\n${txt}`);
      else parts.push(txt);
    }
    const text = parts.join("\n\n").trim();
    const warnings: string[] = [];
    if (ocrPages.length > 0) {
      warnings.push(
        `Local OCR ran on ${ocrPages.length} page${ocrPages.length === 1 ? "" : "s"} (${ocrPages.join(", ")}). Cursive handwriting may need a quick look in the text box below.`,
      );
    }
    if (!text) {
      warnings.push(
        "No readable text was detected on the selected pages — try a sharper scan or enable Force OCR.",
      );
    }
    onProgress?.({ phase: "done", message: "Ready to read aloud", fraction: 1 });
    return {
      text,
      pages: totalPages,
      processedPages: targets,
      usedOcr: ocrPages.length > 0,
      ocrPages,
      warnings,
    };
  } finally {
    activeLog = null;
    if (ocrWorker) {
      try {
        await ocrWorker.terminate();
      } catch {
        /* already terminated */
      }
    }
    try {
      await task.destroy();
    } catch {
      try {
        await (doc as { destroy?: () => Promise<void> } | null)?.destroy?.();
      } catch {
        /* already torn down */
      }
    }
  }
}

/** Extract text from an uploaded image of printed or handwritten notes. */
export async function extractImageTextForReading(
  file: File,
  opts: Pick<ExtractPdfOptions, "signal" | "onProgress" | "maxOcrDim"> = {},
): Promise<ExtractResult> {
  const { signal, onProgress, maxOcrDim = DEFAULT_MAX_OCR_DIM } = opts;
  throwIfAborted(signal);
  onProgress?.({
    phase: "loading-ocr",
    message: "Loading offline OCR engine…",
    fraction: 0.15,
  });

  const bitmapUrl = URL.createObjectURL(file);
  let ocrWorker: Awaited<ReturnType<typeof createLocalOcrWorker>> | null = null;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode that image."));
      el.src = bitmapUrl;
    });
    throwIfAborted(signal);

    const maxSide = Math.max(img.naturalWidth, img.naturalHeight) || 1;
    const scale = maxSide > maxOcrDim ? maxOcrDim / maxSide : maxSide < 1000 ? 1.5 : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is unavailable in this browser.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    preprocessCanvasForOcr(canvas);

    ocrWorker = await createLocalOcrWorker((status, prog) => {
      if (status !== "recognizing text") return;
      onProgress?.({
        phase: "ocr",
        message: `Reading image (${Math.round(prog * 100)}%)…`,
        page: 1,
        totalPages: 1,
        fraction: 0.25 + prog * 0.72,
      });
    });
    throwIfAborted(signal);
    const { data } = await ocrWorker.recognize(canvas);
    canvas.width = 0;
    canvas.height = 0;
    const text = cleanOcrText(data.text || "");
    onProgress?.({ phase: "done", message: "Ready to read aloud", fraction: 1 });
    return {
      text,
      pages: 1,
      processedPages: [1],
      usedOcr: true,
      ocrPages: [1],
      warnings: [
        text
          ? "Local OCR read this image. Review any tricky handwritten words in the text box below."
          : "No readable text was detected in this image — try higher contrast or straighter framing.",
      ],
    };
  } finally {
    URL.revokeObjectURL(bitmapUrl);
    if (ocrWorker) {
      try {
        await ocrWorker.terminate();
      } catch {
        /* already terminated */
      }
    }
  }
}

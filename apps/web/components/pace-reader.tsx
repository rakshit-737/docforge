"use client";
/* ============================================================
   pace-reader.tsx — PaceReader integrated into DocForge (/read).

   Reads any document, PDF (digital OR scanned/handwritten via
   local Tesseract OCR), image of handwritten notes, or pasted
   pseudocode aloud — one line at a time, symbols and indentation
   included — or continuously at prose speed.

   100% client-side: Web Speech API for voice, pdfjs-dist for
   text extraction, and same-origin Tesseract LSTM WASM (/ocr/)
   for scanned & handwritten pages.
   ============================================================ */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ToastRack } from "@/components/find-bar";
import { SoundControl } from "@/components/sound-control";
import { toast } from "@/lib/find";
import {
  getKokoroStatus,
  KokoroAudioPlayer,
  type KokoroLoadProgress,
  type KokoroStatus,
  loadKokoroVoice,
  subscribeKokoro,
  synthesizeKokoro,
} from "@/lib/kokoro-client";
import {
  detectIndentUnit,
  indentLevel,
  PACE_EXAMPLE_TEXT,
  parseSpeechLines,
  type SpeechLine,
  spellOut,
  verbalize,
} from "@/lib/pace-symbols";
import {
  cleanProseForSpeech,
  isLikelyRoboticVoice,
  KOKORO_VOICES,
  type KokoroVoiceId,
  looksLikeCode,
  pickBestSpeechVoice,
  rankSpeechVoices,
  scoreSpeechVoice,
} from "@/lib/pace-voices";
import {
  extractImageTextForReading,
  extractPdfTextForReading,
  type OcrProgress,
} from "@/lib/pdf-ocr";
import { consumeReadPayload, stashStudioFromReader } from "@/lib/read-handoff";
import { useUiStore } from "@/lib/store";

const STORAGE_KEY = "docforge.paceReader.v2";
const LEGACY_STORAGE_KEY = "docforge.paceReader.v1";

type TtsEngine = "browser" | "kokoro";

interface SavedPrefs {
  text?: string;
  rate?: number;
  pitch?: number;
  voiceURI?: string;
  mode?: "manual" | "auto-gap";
  autoGap?: number;
  speakSymbols?: boolean;
  speakIndent?: boolean;
  engine?: TtsEngine;
  kokoroVoice?: KokoroVoiceId;
}

function formatSpokenLine(
  rawLine: string,
  opts: { speakSymbols: boolean; speakIndent: boolean; indentUnit: number },
): string {
  if (opts.speakSymbols) return verbalize(rawLine, opts);
  const cleaned = cleanProseForSpeech(rawLine);
  if (!cleaned) return "";
  return opts.speakIndent
    ? verbalize(cleaned, { speakSymbols: false, speakIndent: true, indentUnit: opts.indentUnit })
    : cleaned;
}

const RULED_PAPER_STYLE = {
  backgroundColor: "#f7f2e4",
  backgroundImage:
    "repeating-linear-gradient(to bottom, #f7f2e4 0, #f7f2e4 calc(2.1rem - 1px), #d9cfb6 calc(2.1rem - 1px), #d9cfb6 2.1rem)",
} as const;

const NOTEBOOK_STYLE = {
  backgroundColor: "#f7f2e4",
  backgroundImage:
    "repeating-linear-gradient(to bottom, #f7f2e4 0, #f7f2e4 calc(1.85rem - 1px), #d9cfb6 calc(1.85rem - 1px), #d9cfb6 1.85rem)",
} as const;

export function PaceReader() {
  const router = useRouter();
  const theme = useUiStore((s) => s.theme);
  const toggleTheme = useUiStore((s) => s.toggleTheme);

  useEffect(() => {
    try {
      if (localStorage.getItem("docforge.ui.theme") === "dark") {
        useUiStore.setState({ theme: "dark" });
      }
    } catch {}
  }, []);
  const [docTitle, setDocTitle] = useState("Untitled");
  const [text, setText] = useState("");
  const [rawSource, setRawSource] = useState<string | null>(null);
  const [renderedText, setRenderedText] = useState<string | null>(null);
  const [sourceView, setSourceView] = useState<"rendered" | "source">("rendered");

  const [lines, setLines] = useState<SpeechLine[]>([]);
  const [indentUnit, setIndentUnit] = useState(4);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [sessionActive, setSessionActive] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [paused, setPaused] = useState(false);
  const [waitingForNext, setWaitingForNext] = useState(false);
  const [inGap, setInGap] = useState(false);
  const [previewLabel, setPreviewLabel] = useState<"speaks" | "spelling">("speaks");
  const [spokenText, setSpokenText] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [statusKind, setStatusKind] = useState<"idle" | "error" | "ok">("idle");

  // Preferences — natural prose defaults out of the box (no drunken 0.6x "comma/dot")
  const [rate, setRate] = useState(0.95);
  const [pitch, setPitch] = useState(1.0);
  const [voiceURI, setVoiceURI] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [mode, setMode] = useState<"manual" | "auto-gap">("auto-gap");
  const [autoGap, setAutoGap] = useState(0);
  const [speakSymbols, setSpeakSymbols] = useState(false);
  const [speakIndent, setSpeakIndent] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Neural AI Voice (opt-in Kokoro-82M) state
  const [engine, setEngine] = useState<TtsEngine>("browser");
  const [kokoroVoice, setKokoroVoice] = useState<KokoroVoiceId>("af_heart");
  const [kokoroStatus, setKokoroStatus] = useState<KokoroStatus>(() => getKokoroStatus());
  const [kokoroProgress, setKokoroProgress] = useState<KokoroLoadProgress>({
    fraction: 0,
    message: "",
  });

  // Import / OCR state
  const [forceOcr, setForceOcr] = useState(false);
  const [pageRange, setPageRange] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<OcrProgress | null>(null);
  const [ocrWarnings, setOcrWarnings] = useState<string[]>([]);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const ocrAbortRef = useRef<AbortController | null>(null);
  const runPdfBytesRef = useRef<
    (bytes: ArrayBuffer, title: string, opts?: { force?: boolean; range?: string }) => Promise<void>
  >(async () => {});
  const runImageFileRef = useRef<(file: File) => Promise<void>>(async () => {});
  const gapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gapIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeLineElRef = useRef<HTMLButtonElement | null>(null);
  const kokoroPlayerRef = useRef<KokoroAudioPlayer | null>(null);
  const speakSeqRef = useRef(0);
  const prefetchRef = useRef<{
    key: string;
    promise: Promise<{ pcm: Float32Array; sampleRate: number }>;
  } | null>(null);

  // Refs for callbacks driven by Web Speech / Web Audio events & keyboard shortcuts
  const sessionRef = useRef(false);
  const linesRef = useRef<SpeechLine[]>([]);
  const idxRef = useRef(0);
  const indentRef = useRef(4);
  const pausedRef = useRef(false);
  const waitingRef = useRef(false);
  const prefsRef = useRef({
    rate,
    pitch,
    voiceURI,
    mode,
    autoGap,
    speakSymbols,
    speakIndent,
    engine,
    kokoroVoice,
  });

  sessionRef.current = sessionActive;
  linesRef.current = lines;
  idxRef.current = currentIndex;
  indentRef.current = indentUnit;
  pausedRef.current = paused;
  waitingRef.current = waitingForNext;
  prefsRef.current = {
    rate,
    pitch,
    voiceURI,
    mode,
    autoGap,
    speakSymbols,
    speakIndent,
    engine,
    kokoroVoice,
  };

  useEffect(() => {
    kokoroPlayerRef.current = new KokoroAudioPlayer();
    const unsub = subscribeKokoro((s, p) => {
      setKokoroStatus(s);
      setKokoroProgress(p);
    });
    return () => {
      unsub();
      kokoroPlayerRef.current?.dispose();
      kokoroPlayerRef.current = null;
    };
  }, []);

  const enableAiVoice = useCallback(async () => {
    try {
      setEngine("kokoro");
      await loadKokoroVoice();
      toast("AI Voice ready — cached locally for offline playback");
    } catch (err) {
      setEngine("browser");
      const msg = err instanceof Error ? err.message : "Could not load AI Voice";
      setStatusMsg(msg);
      setStatusKind("error");
      toast(msg, "warn", 5000);
    }
  }, []);

  const setStatus = useCallback((msg: string, kind: "idle" | "error" | "ok" = "idle") => {
    setStatusMsg(msg);
    setStatusKind(kind);
  }, []);

  const clearGapTimers = useCallback(() => {
    if (gapTimerRef.current) {
      clearTimeout(gapTimerRef.current);
      gapTimerRef.current = null;
    }
    if (gapIntervalRef.current) {
      clearInterval(gapIntervalRef.current);
      gapIntervalRef.current = null;
    }
    setInGap(false);
  }, []);

  const cancelSpeech = useCallback(() => {
    speakSeqRef.current++;
    clearGapTimers();
    kokoroPlayerRef.current?.stop();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
    setPaused(false);
    setWaitingForNext(false);
    pausedRef.current = false;
    waitingRef.current = false;
  }, [clearGapTimers]);

  const speakCurrentLineRef = useRef<(idx?: number) => void>(() => {});
  const startAutoGapRef = useRef<() => void>(() => {});

  const prefetchNextKokoro = useCallback((nextIdx: number) => {
    const p = prefsRef.current;
    if (p.engine !== "kokoro" || getKokoroStatus() !== "ready") return;
    const nextLine = linesRef.current[nextIdx];
    if (!nextLine) return;
    const spoken = formatSpokenLine(nextLine.text, {
      speakSymbols: p.speakSymbols,
      speakIndent: p.speakIndent,
      indentUnit: indentRef.current,
    });
    if (!spoken) return;
    const key = `${p.kokoroVoice}|${p.rate.toFixed(2)}|${spoken}`;
    if (prefetchRef.current?.key === key) return;
    const promise = synthesizeKokoro(spoken, p.kokoroVoice, p.rate);
    promise.catch(() => {});
    prefetchRef.current = { key, promise };
  }, []);

  const speakUtterance = useCallback(
    (utterText: string, onDone: () => void, prefetchNextIdx?: number) => {
      const p = prefsRef.current;
      const mySeq = ++speakSeqRef.current;

      // Neural AI Voice path (Kokoro-82M via Web Worker + Web Audio PCM)
      if (p.engine === "kokoro") {
        const key = `${p.kokoroVoice}|${p.rate.toFixed(2)}|${utterText}`;
        const hit = prefetchRef.current?.key === key ? prefetchRef.current.promise : null;
        if (!hit)
          setStatus(getKokoroStatus() === "ready" ? "Generating voice…" : "Loading AI voice…");

        const job = hit ?? synthesizeKokoro(utterText, p.kokoroVoice, p.rate);
        void job
          .then(async ({ pcm, sampleRate }) => {
            if (!sessionRef.current || speakSeqRef.current !== mySeq) return;
            const player = kokoroPlayerRef.current;
            if (!player) return;
            await player.play(
              pcm,
              sampleRate,
              () => {
                if (speakSeqRef.current !== mySeq) return;
                setStatus("");
                setSpeaking(true);
                if (typeof prefetchNextIdx === "number") prefetchNextKokoro(prefetchNextIdx);
              },
              () => {
                if (speakSeqRef.current !== mySeq) return;
                setSpeaking(false);
                if (!sessionRef.current) return;
                onDone();
              },
            );
          })
          .catch((err) => {
            if (speakSeqRef.current !== mySeq) return;
            setSpeaking(false);
            const msg = err instanceof Error ? err.message : "Neural voice failed";
            setStatus(msg, "error");
            setWaitingForNext(true);
            waitingRef.current = true;
          });
        return;
      }

      // Browser Web Speech API fallback (smartly ranked voice selection)
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        setStatus("Speech playback is not supported in this browser — try AI Voice.", "error");
        return;
      }
      const utter = new SpeechSynthesisUtterance(utterText);
      utter.rate = p.rate;
      utter.pitch = p.pitch;
      const allVoices = window.speechSynthesis.getVoices();
      const chosen =
        allVoices.find((v) => v.voiceURI === p.voiceURI) ?? pickBestSpeechVoice(allVoices);
      if (chosen) utter.voice = chosen;

      utter.onstart = () => {
        if (speakSeqRef.current !== mySeq) return;
        setStatus("");
        setSpeaking(true);
      };
      utter.onend = () => {
        if (speakSeqRef.current !== mySeq) return;
        setSpeaking(false);
        if (!sessionRef.current) return;
        onDone();
      };
      utter.onerror = (e) => {
        if (speakSeqRef.current !== mySeq) return;
        setSpeaking(false);
        if (e.error === "canceled" || e.error === "interrupted") return;
        setStatus(`Speech error: ${e.error}`, "error");
        setWaitingForNext(true);
        waitingRef.current = true;
      };

      window.speechSynthesis.speak(utter);
      // Chrome bug workaround: kick synthesis if it initializes paused.
      window.setTimeout(() => {
        if (
          sessionRef.current &&
          speakSeqRef.current === mySeq &&
          window.speechSynthesis.paused &&
          !pausedRef.current
        ) {
          window.speechSynthesis.resume();
        }
      }, 100);
    },
    [prefetchNextKokoro, setStatus],
  );

  const speakCurrentLine = useCallback(
    (overrideIdx?: number) => {
      const list = linesRef.current;
      let targetIdx = overrideIdx ?? idxRef.current;
      if (!sessionRef.current || !list[targetIdx]) return;

      cancelSpeech();
      const p = prefsRef.current;

      // In prose mode, skip lines that become empty once Markdown markers are stripped
      let spoken = "";
      while (targetIdx < list.length) {
        const candidate = list[targetIdx];
        if (!candidate) break;
        spoken = formatSpokenLine(candidate.text, {
          speakSymbols: p.speakSymbols,
          speakIndent: p.speakIndent,
          indentUnit: indentRef.current,
        });
        if (spoken) break;
        targetIdx++;
      }

      if (targetIdx >= list.length || !spoken) {
        setStatus(`Finished all ${list.length} lines.`, "ok");
        setWaitingForNext(true);
        waitingRef.current = true;
        return;
      }

      idxRef.current = targetIdx;
      setCurrentIndex(targetIdx);
      setPreviewLabel("speaks");
      setSpokenText(spoken);

      speakUtterance(
        spoken,
        () => {
          if (idxRef.current >= linesRef.current.length - 1) {
            setStatus(`Finished all ${linesRef.current.length} lines.`, "ok");
            setWaitingForNext(true);
            waitingRef.current = true;
            return;
          }
          if (prefsRef.current.mode === "auto-gap") {
            startAutoGapRef.current();
          } else {
            setWaitingForNext(true);
            waitingRef.current = true;
            setStatus("Line done — press Next (→) when ready.");
          }
        },
        targetIdx + 1,
      );
    },
    [cancelSpeech, setStatus, speakUtterance],
  );
  speakCurrentLineRef.current = speakCurrentLine;

  const startAutoGap = useCallback(() => {
    clearGapTimers();
    const waitSec = prefsRef.current.autoGap;
    if (waitSec <= 0) {
      gapTimerRef.current = setTimeout(() => {
        gapTimerRef.current = null;
        if (sessionRef.current && !pausedRef.current) {
          speakCurrentLineRef.current(idxRef.current + 1);
        }
      }, 150);
      return;
    }

    let remaining = waitSec;
    setInGap(true);
    setStatus(`Next line in ${remaining}s…`);
    gapIntervalRef.current = setInterval(() => {
      remaining--;
      if (remaining > 0) setStatus(`Next line in ${remaining}s…`);
    }, 1000);
    gapTimerRef.current = setTimeout(() => {
      clearGapTimers();
      if (sessionRef.current && !pausedRef.current) {
        speakCurrentLineRef.current(idxRef.current + 1);
      }
    }, waitSec * 1000);
  }, [clearGapTimers, setStatus]);
  startAutoGapRef.current = startAutoGap;

  const spellCurrentLine = useCallback(() => {
    const line = linesRef.current[idxRef.current];
    if (!sessionRef.current || !line) return;
    cancelSpeech();
    const spoken = spellOut(line.text, {
      speakIndent: prefsRef.current.speakIndent,
      indentUnit: indentRef.current,
    });
    setPreviewLabel("spelling");
    setSpokenText(spoken);
    speakUtterance(spoken, () => {
      setWaitingForNext(true);
      waitingRef.current = true;
      setStatus("Spelled out — press Next when ready.");
    });
  }, [cancelSpeech, setStatus, speakUtterance]);

  const startSession = useCallback(() => {
    if (
      prefsRef.current.engine === "browser" &&
      (typeof window === "undefined" || !("speechSynthesis" in window))
    ) {
      setStatus("Web Speech API is not supported here — click Use AI Voice instead.", "error");
      return;
    }
    const parsed = parseSpeechLines(text);
    if (!parsed.length) {
      setStatus("Nothing to read yet — open a PDF, photo, or paste text first.", "error");
      return;
    }
    const unit = detectIndentUnit(parsed.map((l) => l.text));
    linesRef.current = parsed;
    indentRef.current = unit;
    idxRef.current = 0;
    sessionRef.current = true;
    setLines(parsed);
    setIndentUnit(unit);
    setCurrentIndex(0);
    setSessionActive(true);
    setStatus("");
    speakCurrentLine(0);
  }, [setStatus, speakCurrentLine, text]);

  const stopSession = useCallback(() => {
    sessionRef.current = false;
    setSessionActive(false);
    cancelSpeech();
    setSpokenText("");
    setStatus("Stopped.");
  }, [cancelSpeech, setStatus]);

  const goNext = useCallback(() => {
    if (!sessionRef.current) return;
    clearGapTimers();
    if (idxRef.current < linesRef.current.length - 1) {
      speakCurrentLine(idxRef.current + 1);
    } else {
      setStatus("Already at the last line.", "error");
    }
  }, [clearGapTimers, setStatus, speakCurrentLine]);

  const goPrev = useCallback(() => {
    if (!sessionRef.current || idxRef.current <= 0) return;
    clearGapTimers();
    speakCurrentLine(idxRef.current - 1);
  }, [clearGapTimers, speakCurrentLine]);

  const repeatLine = useCallback(() => {
    if (!sessionRef.current) return;
    clearGapTimers();
    speakCurrentLine(idxRef.current);
  }, [clearGapTimers, speakCurrentLine]);

  const togglePause = useCallback(() => {
    if (!sessionRef.current) return;
    if (gapTimerRef.current || gapIntervalRef.current) {
      clearGapTimers();
      setPaused(true);
      pausedRef.current = true;
      setStatus("Paused.");
      return;
    }
    if (prefsRef.current.engine === "kokoro") {
      const player = kokoroPlayerRef.current;
      if (player) {
        if (player.isPaused()) {
          void player.resume();
          setPaused(false);
          pausedRef.current = false;
          setStatus("");
        } else if (speaking) {
          void player.pause();
          setPaused(true);
          pausedRef.current = true;
          setStatus("Paused.");
        } else if (waitingRef.current) {
          const next = !pausedRef.current;
          setPaused(next);
          pausedRef.current = next;
          setStatus(next ? "Paused." : "Line done — press Next (→) when ready.");
        }
      }
      return;
    }
    const synth = typeof window !== "undefined" ? window.speechSynthesis : null;
    if (synth?.speaking) {
      if (synth.paused) {
        synth.resume();
        setPaused(false);
        pausedRef.current = false;
        setStatus("");
      } else {
        synth.pause();
        setPaused(true);
        pausedRef.current = true;
        setStatus("Paused.");
      }
    } else if (pausedRef.current && prefsRef.current.mode === "auto-gap") {
      setPaused(false);
      pausedRef.current = false;
      startAutoGap();
    } else if (waitingRef.current) {
      const next = !pausedRef.current;
      setPaused(next);
      pausedRef.current = next;
      setStatus(next ? "Paused." : "Line done — press Next (→) when ready.");
    }
  }, [clearGapTimers, setStatus, speaking, startAutoGap]);

  // Apply preset quickly for study vs normal prose read-aloud.
  const applyPreset = (kind: "study" | "prose", silent = false) => {
    if (kind === "study") {
      setRate(0.8);
      setSpeakSymbols(true);
      setSpeakIndent(true);
      setMode("manual");
      if (!silent) toast("Study pace — speaks symbols & indentation, manual advance");
    } else {
      setRate(0.95);
      setSpeakSymbols(false);
      setSpeakIndent(false);
      setMode("auto-gap");
      setAutoGap(0);
      if (!silent) toast("Prose pace — natural speed, continuous reading");
    }
  };

  const applyModeForContent = useCallback((content: string) => {
    if (looksLikeCode(content)) {
      setRate(0.8);
      setSpeakSymbols(true);
      setSpeakIndent(true);
      setMode("manual");
    } else {
      setRate(0.95);
      setSpeakSymbols(false);
      setSpeakIndent(false);
      setMode("auto-gap");
      setAutoGap(0);
    }
  }, []);

  // File extraction (PDF, handwritten/scanned PDF via OCR, image, or text)
  const runPdfBytes = useCallback(
    async (bytes: ArrayBuffer, title: string, opts?: { force?: boolean; range?: string }) => {
      ocrAbortRef.current?.abort();
      const ctrl = new AbortController();
      ocrAbortRef.current = ctrl;
      if (sessionRef.current) stopSession();
      setExtracting(true);
      setOcrWarnings([]);
      setDocTitle(title);
      setRawSource(null);
      setRenderedText(null);
      setOcrProgress({ phase: "opening", message: "Opening PDF…", fraction: 0.02 });
      try {
        const res = await extractPdfTextForReading(bytes, {
          forceOcr: opts?.force ?? forceOcr,
          pageRange: opts?.range ?? pageRange,
          signal: ctrl.signal,
          onProgress: setOcrProgress,
        });
        setText(res.text);
        setOcrWarnings(res.warnings);
        if (res.text) {
          applyModeForContent(res.text);
          setStatus(
            res.usedOcr
              ? `Extracted ${res.ocrPages.length} OCR page${res.ocrPages.length === 1 ? "" : "s"} — press Start reading.`
              : `Loaded ${res.processedPages.length} page${res.processedPages.length === 1 ? "" : "s"} — press Start reading.`,
            "ok",
          );
        } else {
          setStatus("No readable text found.", "error");
        }
      } catch (err) {
        if ((err as Error)?.name === "AbortError") {
          setStatus("Cancelled.");
        } else {
          const msg = err instanceof Error ? err.message : "Could not read that PDF";
          setStatus(msg, "error");
          toast(msg, "warn", 5000);
        }
      } finally {
        setExtracting(false);
        setOcrProgress(null);
        if (ocrAbortRef.current === ctrl) ocrAbortRef.current = null;
      }
    },
    [applyModeForContent, forceOcr, pageRange, setStatus, stopSession],
  );
  runPdfBytesRef.current = runPdfBytes;

  const runImageFile = useCallback(
    async (file: File) => {
      ocrAbortRef.current?.abort();
      const ctrl = new AbortController();
      ocrAbortRef.current = ctrl;
      if (sessionRef.current) stopSession();
      setExtracting(true);
      setOcrWarnings([]);
      setDocTitle(file.name.replace(/\.[a-z0-9]+$/i, "") || "Handwritten note");
      setRawSource(null);
      setRenderedText(null);
      setOcrProgress({
        phase: "loading-ocr",
        message: "Loading offline OCR engine…",
        fraction: 0.1,
      });
      try {
        const res = await extractImageTextForReading(file, {
          signal: ctrl.signal,
          onProgress: setOcrProgress,
        });
        setText(res.text);
        setOcrWarnings(res.warnings);
        if (res.text) applyModeForContent(res.text);
        setStatus(
          res.text ? "Image read — review or press Start reading." : "No readable text found.",
          res.text ? "ok" : "error",
        );
      } catch (err) {
        if ((err as Error)?.name === "AbortError") {
          setStatus("Cancelled.");
        } else {
          const msg = err instanceof Error ? err.message : "Could not read that image";
          setStatus(msg, "error");
          toast(msg, "warn", 5000);
        }
      } finally {
        setExtracting(false);
        setOcrProgress(null);
        if (ocrAbortRef.current === ctrl) ocrAbortRef.current = null;
      }
    },
    [applyModeForContent, setStatus, stopSession],
  );
  runImageFileRef.current = runImageFile;

  const handleFile = useCallback(
    async (file: File) => {
      const lower = file.name.toLowerCase();
      if (file.type === "application/pdf" || lower.endsWith(".pdf")) {
        const bytes = await file.arrayBuffer();
        await runPdfBytes(bytes, file.name.replace(/\.pdf$/i, "") || "PDF document");
      } else if (
        /^image\/(png|jpeg|jpg|webp)$/i.test(file.type) ||
        /\.(png|jpe?g|webp)$/i.test(lower)
      ) {
        await runImageFile(file);
      } else if (
        /\.(md|markdown|txt|text|py|js|ts|c|cpp|java|pseudo)$/i.test(lower) ||
        file.type.startsWith("text/")
      ) {
        if (sessionRef.current) stopSession();
        const content = await file.text();
        setDocTitle(file.name.replace(/\.[a-z0-9]+$/i, "") || "Notes");
        setRawSource(null);
        setRenderedText(null);
        setOcrWarnings([]);
        setText(content);
        setStatus(`Loaded ${file.name} — press Start reading.`, "ok");
      } else {
        toast("Upload a PDF, image (PNG/JPEG/WebP), or text/Markdown file", "warn");
      }
    },
    [runImageFile, runPdfBytes, setStatus, stopSession],
  );

  // Restore saved preferences and consume any hand-off from /studio or /pdf once.
  useEffect(() => {
    const incoming = consumeReadPayload();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw) as SavedPrefs;
        if (!incoming && typeof data.text === "string") setText(data.text);
        if (typeof data.rate === "number") setRate(Math.max(0.4, Math.min(1.5, data.rate)));
        if (typeof data.pitch === "number") setPitch(Math.max(0.5, Math.min(2, data.pitch)));
        if (typeof data.voiceURI === "string") setVoiceURI(data.voiceURI);
        if (data.mode === "manual" || data.mode === "auto-gap") setMode(data.mode);
        if (typeof data.autoGap === "number") setAutoGap(Math.max(0, Math.min(10, data.autoGap)));
        if (typeof data.speakSymbols === "boolean") setSpeakSymbols(data.speakSymbols);
        if (typeof data.speakIndent === "boolean") setSpeakIndent(data.speakIndent);
        if (data.engine === "kokoro" || data.engine === "browser") {
          setEngine(data.engine);
        }
        if (data.kokoroVoice && KOKORO_VOICES.some((v) => v.id === data.kokoroVoice)) {
          setKokoroVoice(data.kokoroVoice);
        }
      } else {
        // Carry over only the user's text from v1 so old 0.6x/speakSymbols=true defaults reset cleanly
        const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
        if (!incoming && legacyRaw) {
          const legacy = JSON.parse(legacyRaw) as SavedPrefs;
          if (typeof legacy.text === "string") setText(legacy.text);
        }
      }
    } catch {
      /* corrupt or unavailable storage */
    }

    if (incoming) {
      if (incoming.kind === "text") {
        setDocTitle(incoming.title || "Document");
        setRenderedText(incoming.text);
        setRawSource(incoming.source ?? null);
        setSourceView("rendered");
        setText(incoming.text);
        applyModeForContent(incoming.text);
        setStatus(`Loaded “${incoming.title}” — press Start reading.`, "ok");
      } else if (incoming.kind === "pdf") {
        void runPdfBytesRef.current(incoming.bytes, incoming.title);
      } else if (incoming.kind === "image") {
        void runImageFileRef.current(incoming.file);
      }
    }

    return () => {
      ocrAbortRef.current?.abort();
      if (gapTimerRef.current) clearTimeout(gapTimerRef.current);
      if (gapIntervalRef.current) clearInterval(gapIntervalRef.current);
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [applyModeForContent, setStatus]);

  // Persist preferences and transcript changes.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const payload: SavedPrefs = {
          text,
          rate,
          pitch,
          voiceURI,
          mode,
          autoGap,
          speakSymbols,
          speakIndent,
          engine,
          kokoroVoice,
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        /* quota / private mode */
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [text, rate, pitch, voiceURI, mode, autoGap, speakSymbols, speakIndent, engine, kokoroVoice]);

  // Populate Web Speech voices ranked by natural quality (never alphabetical novelty/espeak).
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const loadVoices = () => {
      const list = rankSpeechVoices(window.speechSynthesis.getVoices());
      setVoices(list);
      const best = pickBestSpeechVoice(list);
      setVoiceURI((prev) => {
        const match = list.find((v) => v.voiceURI === prev);
        if (match && (!isLikelyRoboticVoice(match) || !best || scoreSpeechVoice(best) < 0)) {
          return prev;
        }
        return best?.voiceURI ?? "";
      });
    };
    loadVoices();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", loadVoices);
  }, []);

  // Keep spoken preview synced when toggles change mid-session.
  useEffect(() => {
    if (!sessionActive || !lines[currentIndex]) return;
    const line = lines[currentIndex];
    if (!line) return;
    setSpokenText(
      previewLabel === "spelling"
        ? spellOut(line.text, { speakIndent, indentUnit })
        : formatSpokenLine(line.text, { speakSymbols, speakIndent, indentUnit }),
    );
  }, [sessionActive, lines, currentIndex, speakSymbols, speakIndent, indentUnit, previewLabel]);

  // Scroll active line into view inside the notebook.
  useEffect(() => {
    if (sessionActive && currentIndex >= 0) {
      activeLineElRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [currentIndex, sessionActive]);

  // Keyboard shortcuts during an active reading session.
  useEffect(() => {
    if (!sessionActive) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement | null)?.tagName ?? "";
      const inField = tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT";
      if (inField && e.key !== "Escape") return;
      if (e.key === " ") {
        e.preventDefault();
        togglePause();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        repeatLine();
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        spellCurrentLine();
      } else if (e.key === "Escape") {
        e.preventDefault();
        stopSession();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sessionActive, togglePause, goNext, goPrev, repeatLine, spellCurrentLine, stopSession]);

  // Window-wide drag and drop.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragOver(true);
    };
    const onLeave = () => {
      if (--depth <= 0) {
        depth = 0;
        setDragOver(false);
      }
    };
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      depth = 0;
      setDragOver(false);
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      e.preventDefault();
      void handleFile(f);
    };
    window.addEventListener("dragenter", onEnter, true);
    window.addEventListener("dragleave", onLeave, true);
    window.addEventListener("dragover", onOver, true);
    window.addEventListener("drop", onDrop, true);
    return () => {
      window.removeEventListener("dragenter", onEnter, true);
      window.removeEventListener("dragleave", onLeave, true);
      window.removeEventListener("dragover", onOver, true);
      window.removeEventListener("drop", onDrop, true);
    };
  }, [handleFile]);

  const sendToStudio = () => {
    if (!text.trim()) {
      toast("Nothing to send yet", "warn");
      return;
    }
    const md = `# ${docTitle}\n\n${text.trim()}\n`;
    stashStudioFromReader(docTitle, rawSource ?? md);
    router.push("/studio");
  };

  const activeLine = sessionActive ? lines[currentIndex] : undefined;
  const activeIndent = activeLine ? indentLevel(activeLine.text, indentUnit) : 0;
  const progressPct = lines.length ? Math.round(((currentIndex + 1) / lines.length) * 100) : 0;
  const selectedBrowserVoice = voices.find((v) => v.voiceURI === voiceURI) ?? voices[0];
  const selectedKokoroInfo = KOKORO_VOICES.find((v) => v.id === kokoroVoice) ?? KOKORO_VOICES[0];
  const browserVoiceIsRobotic =
    engine === "browser" && voices.length > 0 && isLikelyRoboticVoice(selectedBrowserVoice);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-desk" data-shell="">
      {/* Cohesive single-hairline masthead matching /, /studio, and /pdf */}
      <header
        data-chrome=""
        className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-desk px-3 py-2 sm:px-4"
      >
        <Link
          href="/"
          className="inline-flex shrink-0 items-center gap-2 font-display text-[19px] font-bold tracking-tight text-ink"
        >
          <span className="h-[7px] w-[7px] rounded-full bg-press" aria-hidden="true" />
          DocForge
        </Link>
        <nav
          aria-label="Workspace routes"
          className="hidden items-center gap-1 border-l border-line pl-3 sm:flex"
        >
          <Link href="/studio" className="btn-quiet">
            Studio
          </Link>
          <Link href="/pdf" className="btn-quiet">
            PDF Bench
          </Link>
          <span
            aria-current="page"
            className="rounded-desk px-2 py-1 text-[12.5px] font-medium text-ink"
          >
            PaceReader
          </span>
        </nav>
        <span className="border-l border-line pl-2.5 font-mono text-[11.5px] text-ink-2 sm:hidden">
          PaceReader
        </span>
        {docTitle !== "Untitled" ? (
          <span
            className="hidden max-w-44 truncate font-mono text-[11.5px] text-ink-3 lg:inline"
            title={docTitle}
          >
            {docTitle}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="btn-quiet hidden sm:inline-flex"
            aria-pressed={theme === "dark"}
            onClick={toggleTheme}
          >
            {theme === "dark" ? "Day desk" : "Night shift"}
          </button>
          <SoundControl />
          <button
            type="button"
            className="btn-ghost disabled:opacity-60"
            disabled={extracting}
            onClick={() => fileInputRef.current?.click()}
          >
            {extracting ? (
              "Reading…"
            ) : (
              <>
                Open<span className="hidden sm:inline"> file</span>
              </>
            )}
          </button>
          <button
            type="button"
            className={`btn-ghost disabled:opacity-45 ${text.trim() ? "" : "hidden sm:inline-flex"}`}
            disabled={!text.trim()}
            onClick={sendToStudio}
            title="Open this transcript as an editable DocForge document"
          >
            Send to Studio
          </button>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:py-8">
        <div className="mx-auto flex w-full max-w-[840px] flex-col gap-5 pb-12">
          {/* Upload + OCR bar */}
          <section className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line pb-4 text-[12.5px] text-ink-2">
            <button
              type="button"
              className="btn-ghost border-rule/45 text-ink disabled:opacity-60"
              disabled={extracting}
              onClick={() => fileInputRef.current?.click()}
            >
              Upload PDF or note photo
            </button>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={forceOcr}
                onChange={(e) => setForceOcr(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--pri)]"
              />
              <span>Handwritten / scanned OCR</span>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="font-mono text-[11px] uppercase tracking-wider text-ink-3">
                Pages
              </span>
              <input
                type="text"
                value={pageRange}
                onChange={(e) => setPageRange(e.target.value)}
                placeholder="all (e.g. 1-3)"
                aria-label="PDF page range to read"
                className="h-7 w-32 rounded-desk border border-line bg-tray px-2 font-mono text-[11.5px] text-ink placeholder:text-ink-3 focus:border-rule focus:outline-none"
              />
            </label>
            <div className="flex items-center gap-1.5 sm:ml-auto">
              <button
                type="button"
                className="btn-quiet text-[12px]"
                onClick={() => applyPreset("study")}
                title="Slow pace (0.6x), speaks every symbol & indent, manual advance"
              >
                Study pace
              </button>
              <span className="text-line" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                className="btn-quiet text-[12px]"
                onClick={() => applyPreset("prose")}
                title="Natural pace (1.0x), continuous reading"
              >
                Prose pace
              </button>
            </div>
          </section>

          {/* Extraction / OCR progress */}
          {extracting && ocrProgress ? (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-col gap-1.5 border border-line bg-tray px-4 py-3"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-[12px] text-ink">{ocrProgress.message}</span>
                <button
                  type="button"
                  className="btn-quiet text-danger"
                  onClick={() => ocrAbortRef.current?.abort()}
                >
                  Cancel
                </button>
              </div>
              <div className="h-1.5 w-full bg-surface">
                <div
                  className="h-full bg-press transition-[width] duration-200"
                  style={{ width: `${Math.round(ocrProgress.fraction * 100)}%` }}
                />
              </div>
            </div>
          ) : null}

          {ocrWarnings.length > 0 ? (
            <div className="border border-line border-l-4 border-l-warn bg-tray px-4 py-2 text-[12px] leading-relaxed text-ink-2">
              {ocrWarnings.map((w) => (
                <p key={w} className="m-0">
                  {w}
                </p>
              ))}
            </div>
          ) : null}

          {/* Signature ruled-paper current-line strip */}
          <section
            aria-label="Current line"
            className="relative flex min-h-[148px] flex-col justify-center gap-2 overflow-hidden rounded-[3px] border border-rule py-7 pr-6 pl-[4.25rem] shadow-[var(--elev-m)]"
            style={RULED_PAPER_STYLE}
          >
            {/* double red margin rule */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-[3.1rem] w-[2px] bg-[#c9503e]/70"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-[calc(3.1rem+5px)] w-px bg-[#c9503e]/35"
            />
            {/* speaking dot */}
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute top-1/2 left-[1.35rem] h-2.5 w-2.5 -translate-y-1/2 rounded-full bg-[#c9503e] transition-opacity ${
                speaking ? "animate-pulse opacity-100" : "opacity-0"
              }`}
            />

            {!activeLine ? (
              <ol className="m-0 list-none p-0 font-display text-[14px] italic leading-[2.1rem] text-[#5e5a4d] sm:text-[15.5px]">
                <li>
                  <span className="mr-2 font-mono text-[12px] not-italic text-[#c8412c] sm:text-[13px]">
                    1.
                  </span>
                  Upload a PDF or note photo, or paste below.
                </li>
                <li>
                  <span className="mr-2 font-mono text-[12px] not-italic text-[#c8412c] sm:text-[13px]">
                    2.
                  </span>
                  Press Start to read line by line with symbols.
                </li>
                <li>
                  <span className="mr-2 font-mono text-[12px] not-italic text-[#c8412c] sm:text-[13px]">
                    3.
                  </span>
                  Use Next (→), Repeat (R), or Spell (S).
                </li>
              </ol>
            ) : (
              <>
                <div
                  className="whitespace-pre-wrap break-words font-mono text-[clamp(1.1rem,3vw,1.65rem)] font-semibold leading-[2.1rem] text-[#2b3a55]"
                  style={{ paddingLeft: `${Math.min(activeIndent, 6) * 1.1}rem` }}
                >
                  {activeLine.text.replace(/^[\t ]+/, "")}
                </div>
                {spokenText && spokenText !== activeLine.text.trim() ? (
                  <p aria-live="polite" className="m-0 text-[12.5px] leading-snug text-[#6d6859]">
                    <strong className="mr-1.5 font-mono text-[10.5px] uppercase tracking-wider text-[#c9503e]">
                      {previewLabel}
                    </strong>{" "}
                    {spokenText}
                  </p>
                ) : null}
              </>
            )}
          </section>

          {/* Voice engine bar — opt-in Kokoro-82M neural voice or best-ranked browser voice */}
          <section
            aria-label="Voice engine"
            className="flex flex-col gap-2 border-b border-line pb-3.5 text-[12.5px] text-ink-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[10.5px] uppercase tracking-[0.09em] text-ink-3">
                  Voice
                </span>
                {engine === "kokoro" ? (
                  <>
                    <select
                      aria-label="AI voice"
                      value={kokoroVoice}
                      onChange={(e) => {
                        prefetchRef.current = null;
                        setKokoroVoice(e.target.value as KokoroVoiceId);
                      }}
                      className="h-7 rounded-desk border border-line bg-tray px-2 text-[12.5px] text-ink focus:border-rule focus:outline-none"
                    >
                      {KOKORO_VOICES.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label} ({v.accent} · {v.note})
                        </option>
                      ))}
                    </select>
                    <span className="font-mono text-[10.5px] text-ok">
                      {kokoroStatus === "ready"
                        ? "AI · Cached offline"
                        : kokoroStatus === "loading"
                          ? "AI · Loading…"
                          : "AI · Kokoro-82M"}
                    </span>
                  </>
                ) : (
                  <span className="text-ink">
                    {selectedBrowserVoice
                      ? `${selectedBrowserVoice.name}`
                      : "Default browser voice"}
                    <span className="ml-1.5 font-mono text-[10.5px] text-ink-3">
                      ({browserVoiceIsRobotic ? "robotic OS voice" : "browser"})
                    </span>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {engine === "kokoro" ? (
                  kokoroStatus === "ready" ? (
                    <button
                      type="button"
                      className="btn-quiet text-[12px]"
                      onClick={() => {
                        if (sessionActive) cancelSpeech();
                        setEngine("browser");
                      }}
                    >
                      Use browser voice
                    </button>
                  ) : kokoroStatus === "loading" ? (
                    <span className="font-mono text-[11px] tabular-nums text-ink-3">
                      {Math.round(kokoroProgress.fraction * 100)}%
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn-ghost border-press/60 text-ink"
                      onClick={() => void enableAiVoice()}
                    >
                      Download AI Voice (~86 MB)
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    className="btn-ghost border-press/60 text-ink"
                    onClick={() => void enableAiVoice()}
                  >
                    Use AI Voice (Kokoro · ~86 MB)
                  </button>
                )}
              </div>
            </div>

            {kokoroStatus === "loading" ? (
              <div className="flex flex-col gap-1" role="status" aria-live="polite">
                <div className="h-1 w-full overflow-hidden rounded-full bg-surface">
                  <div
                    className="h-full bg-press transition-[width] duration-200"
                    style={{ width: `${Math.max(3, Math.round(kokoroProgress.fraction * 100))}%` }}
                  />
                </div>
                <span className="font-mono text-[10.5px] text-ink-3">{kokoroProgress.message}</span>
              </div>
            ) : browserVoiceIsRobotic ? (
              <p className="m-0 text-[11.5px] text-ink-3">
                This browser only exposes robotic system voices. Click{" "}
                <strong className="font-medium text-ink-2">Use AI Voice</strong> for natural
                human-like narration (one-time cached download, runs locally).
              </p>
            ) : null}
          </section>

          {/* Progress */}
          {sessionActive && lines.length > 0 ? (
            <div className="flex items-center gap-3 px-0.5 font-mono text-[12px] tabular-nums text-ink-2">
              <span>
                Line <strong className="text-ink">{currentIndex + 1}</strong> of{" "}
                <strong className="text-ink">{lines.length}</strong>
              </span>
              <div className="h-1 flex-1 bg-surface">
                <div
                  className="h-full bg-press transition-[width] duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <span className="text-ink-3">{progressPct}%</span>
            </div>
          ) : null}

          {/* Controls */}
          <div className="flex flex-wrap items-center justify-center gap-2">
            {!sessionActive ? (
              <button
                type="button"
                onClick={startSession}
                disabled={extracting}
                className="rounded-desk bg-press px-7 py-2.5 font-mono text-[12.5px] font-semibold uppercase tracking-[0.1em] text-press-ink transition-colors duration-[160ms] ease-desk hover:bg-press-hover disabled:opacity-50"
              >
                Start reading
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={goPrev}
                  disabled={currentIndex <= 0}
                  className="btn-ghost min-h-11 px-4 disabled:opacity-40"
                >
                  ← Prev
                </button>
                <button
                  type="button"
                  onClick={togglePause}
                  disabled={!speaking && !paused && !waitingForNext && !inGap}
                  className="btn-ghost min-h-11 px-4 disabled:opacity-40"
                >
                  {paused ? "Resume" : "Pause"}
                </button>
                <button
                  type="button"
                  onClick={goNext}
                  className="min-h-11 rounded-desk bg-press px-5 font-mono text-[12px] font-semibold uppercase tracking-[0.1em] text-press-ink transition-colors duration-[160ms] ease-desk hover:bg-press-hover"
                >
                  Next →
                </button>
                <button type="button" onClick={repeatLine} className="btn-ghost min-h-11 px-4">
                  Repeat
                </button>
                <button
                  type="button"
                  onClick={spellCurrentLine}
                  className="btn-ghost min-h-11 px-4"
                >
                  Spell
                </button>
                <button
                  type="button"
                  onClick={stopSession}
                  className="min-h-11 border border-danger px-4 font-mono text-[12px] uppercase tracking-wider text-danger hover:bg-surface"
                >
                  Stop
                </button>
              </>
            )}
          </div>

          {sessionActive ? (
            <p className="m-0 text-center font-mono text-[11px] text-ink-3">
              Space pause · → next · ← prev · R repeat · S spell letter-by-letter · Esc stop
            </p>
          ) : null}

          {statusMsg ? (
            <p
              aria-live="polite"
              className={`m-0 min-h-5 text-center font-mono text-[12px] ${
                statusKind === "error"
                  ? "text-danger"
                  : statusKind === "ok"
                    ? "text-ok"
                    : "text-ink-3"
              }`}
            >
              {statusMsg}
            </p>
          ) : null}

          {/* Ruled Notebook view while reading */}
          {sessionActive && lines.length > 0 ? (
            <section
              aria-label="All lines"
              className="relative max-h-[300px] overflow-y-auto rounded-[2px] border border-rule shadow-[var(--elev-m)]"
              style={NOTEBOOK_STYLE}
            >
              <span
                aria-hidden="true"
                className="pointer-events-none sticky top-0 left-[2.9rem] block h-0 w-[2px]"
              />
              {lines.map((l, i) => {
                const isCurrent = i === currentIndex;
                const isDone = i < currentIndex;
                return (
                  <button
                    key={l.rawIndex}
                    ref={isCurrent ? activeLineElRef : undefined}
                    type="button"
                    onClick={() => speakCurrentLine(i)}
                    title="Click to jump here"
                    className={`relative block min-h-[1.85rem] w-full whitespace-pre-wrap break-words border-0 py-0 pr-4 pl-[3.6rem] text-left font-mono text-[13px] leading-[1.85rem] ${
                      isCurrent
                        ? "bg-[#f5e9b8] font-semibold text-[#1d2a42]"
                        : isDone
                          ? "bg-transparent text-[#7d7868] hover:bg-[#c9503e]/10"
                          : "bg-transparent text-[#2b3a55] hover:bg-[#c9503e]/10"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 left-[2.9rem] w-[2px] bg-[#c9503e]/55"
                    />
                    {isCurrent ? (
                      <span aria-hidden="true" className="absolute left-[1.05rem] text-[#c9503e]">
                        ▸
                      </span>
                    ) : isDone ? (
                      <span
                        aria-hidden="true"
                        className="absolute left-[1.1rem] text-[11px] text-[#7d7868]"
                      >
                        ✓
                      </span>
                    ) : null}
                    {l.text}
                  </button>
                );
              })}
            </section>
          ) : null}

          {/* Editable text input (shown when idle so OCR output can be reviewed/edited) */}
          {!sessionActive ? (
            <section className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="paceTextInput"
                  className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-2"
                >
                  Text to read (editable — fix any OCR word right here)
                </label>
                <div className="flex items-center gap-3">
                  {rawSource && renderedText ? (
                    <div className="flex items-center gap-1 font-mono text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          setSourceView("rendered");
                          setText(renderedText);
                        }}
                        className={`border px-2 py-0.5 ${
                          sourceView === "rendered"
                            ? "border-rule bg-tray text-ink"
                            : "border-line text-ink-3 hover:text-ink"
                        }`}
                      >
                        Manuscript
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSourceView("source");
                          setText(rawSource);
                        }}
                        className={`border px-2 py-0.5 ${
                          sourceView === "source"
                            ? "border-rule bg-tray text-ink"
                            : "border-line text-ink-3 hover:text-ink"
                        }`}
                      >
                        Source
                      </button>
                    </div>
                  ) : null}
                  <button
                    type="button"
                    className="btn-quiet text-[11.5px] underline underline-offset-2"
                    onClick={() => {
                      setDocTitle("BinarySearch example");
                      setText(PACE_EXAMPLE_TEXT);
                      setRawSource(null);
                      setRenderedText(null);
                      setOcrWarnings([]);
                      applyPreset("study", true);
                      setStatus("Example loaded (Study pace — reads symbols & indent).", "ok");
                    }}
                  >
                    Load example
                  </button>
                </div>
              </div>
              <textarea
                id="paceTextInput"
                value={text}
                onChange={(e) => setText(e.target.value)}
                spellCheck={false}
                placeholder={
                  "Paste pseudocode, algorithms, or study notes here — or upload a PDF / photo of handwritten notes above.\n\nEvery symbol gets spoken: A[mid] == key reads as “A open bracket mid close bracket double equals key”."
                }
                className="min-h-[210px] w-full resize-y rounded-[3px] border border-line bg-tray p-4 font-mono text-[13.5px] leading-[1.68] text-ink placeholder:text-ink-3 focus:border-rule focus:outline-none"
              />
            </section>
          ) : null}

          {/* Settings accordion */}
          <section className="rounded-[3px] border border-line bg-surface">
            <button
              type="button"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((o) => !o)}
              className="flex w-full items-center justify-between px-4 py-2.5 font-mono text-[11.5px] font-semibold uppercase tracking-[0.1em] text-ink hover:bg-tray"
            >
              <span>Voice &amp; pacing settings</span>
              <span aria-hidden="true">{settingsOpen ? "▴" : "▾"}</span>
            </button>
            {settingsOpen ? (
              <div className="flex flex-col gap-4 border-t border-line px-4 py-4 text-[13px] text-ink">
                <label className="flex cursor-pointer items-center justify-between gap-4">
                  <span>
                    <span className="block font-medium">Speak symbols</span>
                    <span className="block text-[11.5px] text-ink-3">
                      Reads brackets, arrows and operators aloud — ( ) [ ] {`{}`} &lt;- == etc.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={speakSymbols}
                    onChange={(e) => setSpeakSymbols(e.target.checked)}
                    className="h-4 w-4 accent-[var(--pri)]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-4">
                  <span>
                    <span className="block font-medium">Speak indentation</span>
                    <span className="block text-[11.5px] text-ink-3">
                      Says “indent 1”, “indent 2”… so nesting lands in the right column.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={speakIndent}
                    onChange={(e) => setSpeakIndent(e.target.checked)}
                    className="h-4 w-4 accent-[var(--pri)]"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[12px] text-ink-2">
                    Speed <output className="ml-1 font-mono text-ink">{rate.toFixed(2)}×</output>
                  </span>
                  <input
                    type="range"
                    min="0.4"
                    max="1.5"
                    step="0.05"
                    value={rate}
                    onChange={(e) => setRate(Number(e.target.value))}
                    className="accent-[var(--pri)]"
                  />
                </label>

                <div className="flex flex-col gap-1.5">
                  <span className="text-[12px] text-ink-2">Voice engine</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (sessionActive) cancelSpeech();
                        setEngine("browser");
                      }}
                      className={`flex-1 rounded-desk border px-3 py-1.5 font-mono text-[11.5px] ${
                        engine === "browser"
                          ? "border-rule bg-tray font-semibold text-ink"
                          : "border-line text-ink-3 hover:text-ink"
                      }`}
                    >
                      Browser voice
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (kokoroStatus === "ready") setEngine("kokoro");
                        else void enableAiVoice();
                      }}
                      className={`flex-1 rounded-desk border px-3 py-1.5 font-mono text-[11.5px] ${
                        engine === "kokoro"
                          ? "border-rule bg-tray font-semibold text-ink"
                          : "border-line text-ink-3 hover:text-ink"
                      }`}
                    >
                      AI Neural · Kokoro-82M
                    </button>
                  </div>
                </div>

                {engine === "kokoro" ? (
                  <label className="flex flex-col gap-1">
                    <span className="text-[12px] text-ink-2">
                      AI Voice{" "}
                      <span className="font-mono text-[10.5px] text-ink-3">
                        ({selectedKokoroInfo?.accent ?? "US"} ·{" "}
                        {selectedKokoroInfo?.gender ?? "Female"})
                      </span>
                    </span>
                    <select
                      value={kokoroVoice}
                      onChange={(e) => {
                        prefetchRef.current = null;
                        setKokoroVoice(e.target.value as KokoroVoiceId);
                      }}
                      className="rounded-desk border border-line bg-tray px-2.5 py-1.5 text-[13px] text-ink"
                    >
                      {KOKORO_VOICES.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label} ({v.accent} · {v.note})
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <>
                    <label className="flex flex-col gap-1">
                      <span className="text-[12px] text-ink-2">
                        Pitch{" "}
                        <output className="ml-1 font-mono text-ink">{pitch.toFixed(1)}</output>
                      </span>
                      <input
                        type="range"
                        min="0.5"
                        max="2"
                        step="0.05"
                        value={pitch}
                        onChange={(e) => setPitch(Number(e.target.value))}
                        className="accent-[var(--pri)]"
                      />
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="text-[12px] text-ink-2">
                        Browser voice (ranked by quality)
                      </span>
                      <select
                        value={voiceURI}
                        onChange={(e) => setVoiceURI(e.target.value)}
                        className="rounded-desk border border-line bg-tray px-2.5 py-1.5 text-[13px] text-ink"
                      >
                        {voices.length === 0 ? (
                          <option value="">Default browser voice</option>
                        ) : (
                          voices.map((v) => (
                            <option key={v.voiceURI} value={v.voiceURI}>
                              {v.name} ({v.lang})
                              {isLikelyRoboticVoice(v)
                                ? " · robotic"
                                : v.localService
                                  ? ""
                                  : " · cloud"}
                            </option>
                          ))
                        )}
                      </select>
                    </label>
                  </>
                )}

                <div className="flex flex-col gap-1.5">
                  <span className="text-[12px] text-ink-2">Advance mode</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setMode("manual")}
                      className={`flex-1 border px-3 py-1.5 font-mono text-[11.5px] ${
                        mode === "manual"
                          ? "border-rule bg-tray font-semibold text-ink"
                          : "border-line text-ink-3 hover:text-ink"
                      }`}
                    >
                      Manual — I press Next
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode("auto-gap")}
                      className={`flex-1 border px-3 py-1.5 font-mono text-[11.5px] ${
                        mode === "auto-gap"
                          ? "border-rule bg-tray font-semibold text-ink"
                          : "border-line text-ink-3 hover:text-ink"
                      }`}
                    >
                      Auto-gap
                    </button>
                  </div>
                </div>

                {mode === "auto-gap" ? (
                  <label className="flex flex-col gap-1">
                    <span className="text-[12px] text-ink-2">
                      Pause between lines{" "}
                      <output className="ml-1 font-mono text-ink">
                        {autoGap === 0 ? "continuous" : `${autoGap}s`}
                      </output>
                    </span>
                    <input
                      type="range"
                      min="0"
                      max="10"
                      step="1"
                      value={autoGap}
                      onChange={(e) => setAutoGap(Number(e.target.value))}
                      className="accent-[var(--pri)]"
                    />
                  </label>
                ) : null}
              </div>
            ) : null}
          </section>

          <p className="m-0 text-center font-mono text-[11px] text-ink-3">
            No uploads, no API keys — OCR runs on-device via WebAssembly. Browser voices stay local;
            opt-in AI Voice downloads Kokoro-82M (~86 MB) once from Hugging Face and caches it here.
          </p>
        </div>
      </main>

      {dragOver ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center border-2 border-dashed border-rule bg-desk/90 p-8"
        >
          <div className="text-center">
            <p className="font-display text-[22px] italic text-ink-2">
              Drop a PDF, handwritten note, or text file
            </p>
            <p className="mt-2 font-mono text-xs text-ink-3">
              selectable text extracts instantly · scanned &amp; handwritten pages use offline OCR
            </p>
          </div>
        </div>
      ) : null}

      <ToastRack />
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf,image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,.md,.markdown,.txt"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFile(f);
          e.target.value = "";
        }}
      />
    </div>
  );
}

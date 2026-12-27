/* The packages read ambient globals (marked/katex/hljs/docx/Paged) — the
   single-file edition inlines UMD builds, the studio assigns the npm copies.
   Assignment MUST land before any package module executes (engine registers
   its marked extensions at import time), so the packages arrive here via
   dynamic import behind the assignments, and everything downstream awaits
   loadStudio() once. */
import type * as PagedTypes from "pagedjs";

export interface StudioRuntime {
  Engine: typeof import("@docforge/engine");
  Paged: typeof PagedTypes;
}

declare global {
  interface Window {
    __DOCFORGE_RUNTIME__?: Promise<StudioRuntime>;
  }
}

async function boot(): Promise<StudioRuntime> {
  const g = globalThis as Record<string, unknown>;
  /* marked is needed at @docforge/engine import time because parse.ts registers
     marked extensions synchronously; katex and hljs are resolved on demand in
     render.ts only when a document contains equations or fenced code, then warmed
     during idle time so initial boot parses less JavaScript and CSS. */
  const { marked } = await import("marked");
  g.marked = marked;
  /* Paged.js comes in as the prebuilt minified UMD dist — the same build the
     classic edition uses (vendored by sync-assets; the ESM source drags
     es5-ext "#" deep paths Turbopack mis-resolves, and dist/ is unexported). */
  const pagedMod = (await import("./vendor/paged.cjs")) as Record<string, unknown>;
  const Paged = (pagedMod.default ?? pagedMod ?? (g.Paged || g.PagedModule)) as typeof PagedTypes;
  g.Paged = Paged;
  const Engine = await import("@docforge/engine");
  // The exporters read the classic ambient global (export-docx's Engine.* lookups).
  g.Engine = { ...Engine.globalApi };
  return { Engine, Paged };
}

/** Idempotent studio boot — clears failed caches on error so transient
    glitches can be retried instead of permanently wedging the session. */
export function loadStudio(): Promise<StudioRuntime> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("the studio boots in the browser only"));
  }
  window.__DOCFORGE_RUNTIME__ ??= boot().catch((err) => {
    window.__DOCFORGE_RUNTIME__ = undefined;
    throw err;
  });
  return window.__DOCFORGE_RUNTIME__;
}

let katexLoad: Promise<unknown> | null = null;
/** Load KaTeX + its stylesheet lazily on first math block or palette open. */
export function ensureKatex(): Promise<unknown> {
  const g = globalThis as Record<string, unknown>;
  if (g.katex) return Promise.resolve(g.katex);
  katexLoad ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")])
    .then(([mod]) => {
      g.katex = mod.default;
      return g.katex;
    })
    .catch((err) => {
      katexLoad = null;
      throw err;
    });
  return katexLoad;
}

let hljsLoad: Promise<unknown> | null = null;
/** Load highlight.js lazily on first fenced code block or export. */
export function ensureHljs(): Promise<unknown> {
  const g = globalThis as Record<string, unknown>;
  if (g.hljs) return Promise.resolve(g.hljs);
  hljsLoad ??= import("highlight.js/lib/common")
    .then((mod) => {
      g.hljs = mod.default;
      return g.hljs;
    })
    .catch((err) => {
      hljsLoad = null;
      throw err;
    });
  return hljsLoad;
}

const RE_MAYBE_MATH = /\$|\\\[|\\\(|\$\$|\\\)/;
const RE_MAYBE_CODE = /```|~~~/;

/** Pre-load only the optional syntax processors needed for `source`. */
export async function ensureSyntaxForSource(source: string): Promise<void> {
  const pending: Promise<unknown>[] = [];
  if (RE_MAYBE_MATH.test(source)) pending.push(ensureKatex());
  if (RE_MAYBE_CODE.test(source)) pending.push(ensureHljs());
  if (pending.length) await Promise.all(pending);
}

/** Warm KaTeX + hljs after first render settles so typing them later is instant. */
export function warmSyntaxAssets(): void {
  const run = () => {
    void ensureKatex().catch(() => {});
    void ensureHljs().catch(() => {});
  };
  if (typeof window !== "undefined" && "requestIdleCallback" in window) {
    (
      window as Window & { requestIdleCallback(cb: () => void, opts?: { timeout: number }): number }
    ).requestIdleCallback(run, { timeout: 2500 });
  } else {
    setTimeout(run, 1200);
  }
}

/** The docx library is export-time freight — loaded when an export first runs. */
export async function loadDocx(): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  if (!g.docx) g.docx = await import("docx");
}

/** Font bytes reach the exporters through the same __FONT_DATA__ contract the
    single-file edition uses — fetched lazily from the static cuts, cached. */
let fontData: Promise<Record<string, string>> | null = null;
export function loadFontData(): Promise<Record<string, string>> {
  fontData ??= (async () => {
    const { Engine } = await loadStudio();
    const out: Record<string, string> = {};
    const have = (globalThis as { __FONT_DATA__?: Record<string, string> }).__FONT_DATA__ ?? {};
    await Promise.all(
      Engine.EMBEDDED.flatMap((fam) =>
        Object.keys(fam.cuts).map(async (cut) => {
          const key = `${fam.stem}-${Engine.CUT_FILE[cut]}`;
          /* A typeface the reader installed is EMBEDDED too, but its bytes are
             already in hand — there is no file for it under /fonts, and
             asking for one would 404 on every export. */
          if (have[key]) return;
          const file = `${key}.ttf`;
          const res = await fetch(`/fonts/${file}`);
          if (!res.ok) throw new Error(`Failed to fetch /fonts/${file}: ${res.status}`);
          const buf = new Uint8Array(await res.arrayBuffer());
          let bin = "";
          const CHUNK = 0x8000;
          for (let i = 0; i < buf.length; i += CHUNK) {
            bin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
          }
          out[key] = btoa(bin);
        }),
      ),
    );
    /* MERGED, never assigned: the reader's own typefaces (lib/user-fonts.ts)
       land in this same map at boot, and an export must not wipe them. */
    const g2 = globalThis as { __FONT_DATA__?: Record<string, string> };
    g2.__FONT_DATA__ = { ...(g2.__FONT_DATA__ ?? {}), ...out };
    return out;
  })().catch((err) => {
    fontData = null;
    throw err;
  });
  return fontData;
}

/** src/doc.css is the product surface — served verbatim, fetched once. */
let docCss: Promise<string> | null = null;
export function loadDocCss(): Promise<string> {
  docCss ??= fetch("/doc.css")
    .then((r) => {
      if (!r.ok) throw new Error("doc.css failed to load");
      return r.text();
    })
    .catch((err) => {
      docCss = null;
      throw err;
    });
  return docCss;
}

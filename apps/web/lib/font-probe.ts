/* ============================================================
   font-probe.ts — shared cached canvas font availability probe.

   Detects whether a typeface resolves by measuring a probe string against
   three generic fallbacks ("monospace", "sans-serif", "serif"); tries all
   three because a face can happen to match one generic's exact metrics.
   Cached per family name so Toolbar, Settings, and Lint share one pass.
   ============================================================ */

const PROBE = "mmmmmmmmmmlliWWMMwi0Oo—“”";
const GENERICS = ["monospace", "sans-serif", "serif"] as const;

const cache = new Map<string, boolean>();
let probeFn: ((name: string) => boolean) | null = null;

function buildProbe(): (name: string) => boolean {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx =
      typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
  } catch {
    ctx = null;
  }
  if (!ctx) return () => true;
  const c = ctx;
  const widthOf = (font: string) => {
    c.font = font;
    return c.measureText(PROBE).width;
  };
  const base = GENERICS.map((g) => widthOf(`72px ${g}`));
  return (name) => {
    const key = String(name || "");
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const quoted = `"${key.replace(/["\\]/g, "")}"`;
    const found = GENERICS.some((g, i) => widthOf(`72px ${quoted}, ${g}`) !== base[i]);
    cache.set(key, found);
    return found;
  };
}

export function fontInstalled(name: string): boolean {
  probeFn ??= buildProbe();
  return probeFn(name);
}

export function invalidateFontProbeCache(): void {
  cache.clear();
}

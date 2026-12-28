"use client";
/* PaceReader is browser-only (Web Speech API, pdf.js canvas rendering,
   Tesseract WASM worker) — mount client-side like /studio and /pdf. */
import dynamic from "next/dynamic";

const PaceReader = dynamic(() => import("@/components/pace-reader").then((m) => m.PaceReader), {
  ssr: false,
  loading: () => (
    <main className="flex min-h-0 flex-1 items-center justify-center" data-shell="">
      <p className="font-mono text-sm text-ink-3">setting out the ruled sheet…</p>
    </main>
  ),
});

export function ReadClient() {
  return <PaceReader />;
}

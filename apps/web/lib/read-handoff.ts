"use client";
/* ============================================================
   read-handoff.ts — client-side hand-off into /read (PaceReader),
   mirroring stashBenchFile in components/pdf-bench.tsx, plus the
   reverse hand-off ("Send to Studio") for OCR'd handwritten PDFs.
   ============================================================ */

export type ReadPayload =
  | { kind: "text"; title: string; text: string; source?: string }
  | { kind: "pdf"; title: string; bytes: ArrayBuffer }
  | { kind: "image"; title: string; file: File };

let pendingRead: ReadPayload | null = null;
let pendingStudioText: { title: string; source: string } | null = null;

export function stashReadPayload(payload: ReadPayload): void {
  pendingRead = payload;
}

export function consumeReadPayload(): ReadPayload | null {
  const next = pendingRead;
  pendingRead = null;
  return next;
}

export function stashStudioFromReader(title: string, source: string): void {
  pendingStudioText = { title, source };
}

export function consumeStudioFromReader(): { title: string; source: string } | null {
  const next = pendingStudioText;
  pendingStudioText = null;
  return next;
}

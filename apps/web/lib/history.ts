/* ============================================================
   history.ts — the ONE document history (classic main.js ~869-900).

   One undo history for the whole document, whichever pane edited it.
   Entries are source snapshots; edits within ~a second amend the open
   entry so a typing burst is one undo step; the stack caps at 150.
   Undo/redo restore the SOURCE only — exactly the classic applyHistory:
   settings tweaks and the synchronization between the two panes never
   mint history (record() sees an equal snapshot and records nothing).

   Division of labour with CodeMirror: CM6's native history stays wired
   for keystroke-level undo while focus is IN the editor (Mod-z there is
   handled by @codemirror/commands and lands here afterwards as an
   ordinary source change, which the equality/grouping rules absorb).
   Ctrl+Z at the SHELL level — focus in the preview, where the browser
   emits historyUndo/historyRedo beforeinput events that live-edit.ts
   intercepts — goes through THIS store history: the app-level history is
   the single truth for cross-pane edits, as in the classic build.
   ============================================================ */
import { activeDocId } from "./persistence";
import { type SourceSplice, useDocStore } from "./store";

const GROUP_MS = 900;
const CAP = 150;
const MAX_TOTAL_CHARS = 8_000_000;

interface HistoryStack {
  stack: string[];
  idx: number;
  t: number;
  chars: number;
}

/** Minimal single-range splice converting `before` into `after`. */
export function diffSplice(before: string, after: string): SourceSplice {
  let start = 0;
  const minLen = Math.min(before.length, after.length);
  while (start < minLen && before.charCodeAt(start) === after.charCodeAt(start)) {
    start++;
  }
  let endBefore = before.length;
  let endAfter = after.length;
  while (
    endBefore > start &&
    endAfter > start &&
    before.charCodeAt(endBefore - 1) === after.charCodeAt(endAfter - 1)
  ) {
    endBefore--;
    endAfter--;
  }
  return {
    from: start,
    to: endBefore,
    insert: after.slice(start, endAfter),
  };
}

class DocHistory {
  private stacks = new Map<string, HistoryStack>();
  private totalChars = 0;

  private touch(docId: string, entry: HistoryStack): void {
    // Map preserves insertion order; re-insert to keep most-recently-used at the tail.
    this.stacks.delete(docId);
    this.stacks.set(docId, entry);
  }

  private stackFor(docId: string): HistoryStack {
    let entry = this.stacks.get(docId);
    if (!entry) {
      entry = { stack: [], idx: -1, t: 0, chars: 0 };
    }
    this.touch(docId, entry);
    return entry;
  }

  private evict(activeId: string): void {
    while (this.totalChars > MAX_TOTAL_CHARS) {
      let dropped = false;
      for (const [id, entry] of this.stacks) {
        if (id === activeId) continue;
        this.totalChars -= entry.chars;
        this.stacks.delete(id);
        dropped = true;
        break;
      }
      if (!dropped) {
        const active = this.stacks.get(activeId);
        if (!active || active.stack.length <= 1) break;
        const removed = active.stack.shift();
        if (removed !== undefined) {
          active.chars -= removed.length;
          this.totalChars -= removed.length;
          active.idx = Math.max(0, active.idx - 1);
        }
      }
    }
  }

  /** Record a source snapshot for the given (or currently active) document. */
  record(source: string, docId = activeDocId()): void {
    const entry = this.stackFor(docId);
    if (entry.idx >= 0 && entry.stack[entry.idx] === source) return;
    const now = Date.now();
    if (entry.idx >= 0 && now - entry.t < GROUP_MS) {
      const prevLen = entry.stack[entry.idx]?.length ?? 0;
      entry.stack[entry.idx] = source; // amend the open entry
      const delta = source.length - prevLen;
      entry.chars += delta;
      this.totalChars += delta;
    } else {
      const nextIdx = ++entry.idx;
      for (let i = nextIdx; i < entry.stack.length; i++) {
        const len = entry.stack[i]?.length ?? 0;
        entry.chars -= len;
        this.totalChars -= len;
      }
      entry.stack.length = nextIdx; // truncate any redo tail
      entry.stack.push(source);
      entry.chars += source.length;
      this.totalChars += source.length;
      if (entry.stack.length > CAP) {
        const removed = entry.stack.shift();
        if (removed !== undefined) {
          entry.chars -= removed.length;
          this.totalChars -= removed.length;
        }
        entry.idx--;
      }
    }
    entry.t = now;
    this.evict(docId);
  }

  /** Reset a document's history stack cleanly to a freshly loaded base snapshot. */
  reset(source: string, docId = activeDocId()): void {
    const prev = this.stacks.get(docId);
    if (prev) this.totalChars -= prev.chars;
    const entry: HistoryStack = { stack: [source], idx: 0, t: 0, chars: source.length };
    this.totalChars += entry.chars;
    this.touch(docId, entry);
    this.evict(docId);
  }

  clear(docId: string): void {
    const prev = this.stacks.get(docId);
    if (prev) this.totalChars -= prev.chars;
    this.stacks.delete(docId);
  }

  clearAll(): void {
    this.stacks.clear();
    this.totalChars = 0;
  }

  private apply(src: string): void {
    const cur = useDocStore.getState().source;
    if (cur === src) return;
    const { from, to, insert } = diffSplice(cur, src);
    useDocStore.getState().spliceSource(from, to, insert, "source");
  }

  undo(docId = activeDocId()): void {
    const entry = this.stacks.get(docId);
    if (!entry || entry.idx <= 0) return;
    const prev = entry.stack[--entry.idx];
    if (prev === undefined) return;
    entry.t = 0;
    this.apply(prev);
  }

  redo(docId = activeDocId()): void {
    const entry = this.stacks.get(docId);
    if (!entry || entry.idx >= entry.stack.length - 1) return;
    const next = entry.stack[++entry.idx];
    if (next === undefined) return;
    entry.t = 0;
    this.apply(next);
  }

  /** Seed with the current source (unless still at unbooted empty epoch 0) and
      record subsequent edits scoped per document id. */
  attach(): () => void {
    const initial = useDocStore.getState();
    if (initial.docEpoch > 0 || initial.source.length > 0) {
      this.record(initial.source);
    }
    return useDocStore.subscribe((s, prev) => {
      if (s.docEpoch !== prev.docEpoch) {
        const id = activeDocId();
        const existing = this.stacks.get(id);
        if (
          !existing ||
          (existing.stack.length === 1 && existing.stack[0] === "" && prev.docEpoch === 0)
        ) {
          this.reset(s.source, id);
        } else {
          existing.t = 0;
          if (existing.stack[existing.idx] !== s.source) {
            this.record(s.source, id);
          }
        }
        return;
      }
      if (s.source === prev.source) return;
      this.record(s.source);
    });
  }
}

/** Scoped document history — survives component remounts cleanly. */
export const docHistory = new DocHistory();

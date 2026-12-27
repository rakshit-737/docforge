"use client";
/* The stone — hosts the Paged.js deck. React renders the containers once and
   never looks inside; the PreviewController owns everything within. */
import { useEffect, useRef, useState } from "react";
import { attachShotImage, removeShotImage } from "@/lib/attachments";
import { warmSyntaxAssets } from "@/lib/bootstrap";
import { toast } from "@/lib/find";
import { docHistory } from "@/lib/history";
import { LiveEdit } from "@/lib/live-edit";
import { PreviewController } from "@/lib/preview-controller";
import { useDocStore, useUiStore } from "@/lib/store";

type ShotMenu = { idx: number; left: number; top: number };

const DELAY_FOR_ORIGIN = {
  boot: 0,
  "settings-instant": 60,
  attachment: 40,
  "settings-text": 300,
  source: 420,
  live: 1300,
} as const;

export function PreviewDeck({
  controllerRef,
  onRendered,
}: {
  controllerRef: (c: PreviewController | null) => void;
  onRendered?: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const deck = useRef<HTMLDivElement>(null);
  const shotInput = useRef<HTMLInputElement>(null);
  const targetShotIdx = useRef<number | null>(null);
  const docBooted = useUiStore((s) => s.docBooted);
  const controllerHold = useRef<PreviewController | null>(null);
  const composeRef = useRef<((animate?: boolean) => Promise<void>) | null>(null);
  /* False until the press swaps its first galleys in — the skeleton page
     holds the stone so first paint shows paper, not a void. */
  const [pressReady, setPressReady] = useState(false);
  const [shotMenu, setShotMenu] = useState<ShotMenu | null>(null);

  useEffect(() => {
    if (!scroller.current || !deck.current) return;
    const ui = useUiStore.getState();
    let warmed = false;
    const controller = new PreviewController(deck.current, scroller.current, {
      onPageInfo: (t) => useUiStore.getState().setPageInfo(t),
      onBusy: (b) => useUiStore.getState().setBusy(b),
      onZoomPct: (zoomPct) => useUiStore.setState({ zoomPct }),
      onRendered: () => {
        setPressReady(true);
        if (!warmed) {
          warmed = true;
          warmSyntaxAssets();
        }
        onRendered?.();
      },
      onError: (err) => {
        console.error("[DocForge] preview failed", err);
        toast("Preview could not typeset this edit — source is safe", "warn");
      },
      onStaleLiveEdit: () => {
        void composeRef.current?.(false);
      },
    });
    controller.zoomMode = ui.zoomMode;
    controller.zoomVal = ui.zoomVal;
    controllerHold.current = controller;
    controllerRef(controller);

    /* Stage 6 — the manuscript itself is an editing surface. The hooks write
       through the store (a splice, never a clobber) so both panes stay
       downstream of the one source of truth; the press drives the classic
       call points (flush/captureView/arm/restoreView) inside render(). */
    const live = new LiveEdit();
    const compose = (animate = false) => {
      live.flush(); // any pending manuscript edit reaches the source first
      const s = useDocStore.getState();
      return controller.render(s.source, s.settings, s.attachments, { animate }).catch(() => {
        /* surfaced cleanly through controller onError */
      });
    };
    composeRef.current = compose;
    live.attach(deck.current, {
      scroller: scroller.current,
      getSource: () => useDocStore.getState().source,
      setSource: (_src, splice) => {
        useDocStore.getState().spliceSource(splice.from, splice.to, splice.insert, "live");
      },
      revert: () => {
        toast("That part of the manuscript is generated — edit it from the source panel", "warn");
        void compose(false);
      },
      // classic scheduleLiveRender: direct manuscript edits keep the DOM
      // current natively, so the rebuild waits for 1300ms of genuine quiet
      editPending: () => controller.schedule(() => compose(false), 1300),
      undo: () => docHistory.undo(),
      redo: () => docHistory.redo(),
    });
    controller.attachLiveEdit(live);
    const detachHistory = docHistory.attach();

    /* The classic shell shortcut (main.js ~2309): ONE document history for
       both panes. Focus in the manuscript routes Ctrl+Z / Ctrl+Y (and
       Ctrl+Shift+Z) to the store history — keydown, because the browser only
       emits historyUndo/historyRedo beforeinput while its own CE stacks are
       non-empty. Focus in the editor keeps CodeMirror's keystroke-level
       history (see lib/history.ts for the division of labour). */
    const deckEl = deck.current;
    const onHistoryKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k !== "z" && k !== "y") return;
      if (!(e.target instanceof Node) || !deckEl.contains(e.target)) return;
      e.preventDefault();
      live.flush(); // pending manuscript edits reach the source before it moves
      if (k === "y" || e.shiftKey) docHistory.redo();
      else docHistory.undo();
    };
    document.addEventListener("keydown", onHistoryKey);

    /* Classic screenshot placeholder click handling: clicking an empty box opens
       the file picker; clicking an attached figure opens Replace / Remove. */
    const onShotClick = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t || t.closest("figcaption")) return;
      const shot = t.closest<HTMLElement>("figure.shot");
      if (!shot || !deckEl.contains(shot)) return;
      const idx = Number(shot.dataset.idx);
      if (Number.isNaN(idx)) return;
      e.preventDefault();
      if (!shot.dataset.key) {
        setShotMenu(null);
        targetShotIdx.current = idx;
        shotInput.current?.click();
        return;
      }
      const box = shot.getBoundingClientRect();
      const scrollBox = scroller.current?.getBoundingClientRect();
      if (!scrollBox || !scroller.current) return;
      setShotMenu({
        idx,
        left: Math.max(
          12,
          Math.min(
            box.left - scrollBox.left + scroller.current.scrollLeft + box.width / 2,
            scroller.current.scrollLeft + scrollBox.width - 170,
          ),
        ),
        top: Math.max(12, box.top - scrollBox.top + scroller.current.scrollTop + 12),
      });
    };
    deckEl.addEventListener("click", onShotClick);

    const unsub = useDocStore.subscribe((s, prev) => {
      if (!useUiStore.getState().docBooted) return;
      if (
        s.source === prev.source &&
        s.settings === prev.settings &&
        s.attachments === prev.attachments
      ) {
        return;
      }
      const newDoc = s.docEpoch !== prev.docEpoch;
      if (newDoc) {
        setShotMenu(null);
        void compose(true);
        return;
      }
      const delay = DELAY_FOR_ORIGIN[s.lastChangeOrigin] ?? 420;
      controller.schedule(() => compose(false), delay);
    });

    let resizeFrame = 0;
    const onResize = () => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        if (controller.zoomMode === "fit") controller.applyZoom(useDocStore.getState().settings);
      });
    };
    window.addEventListener("resize", onResize);

    /* Ctrl+wheel zooms the preview (classic main.js:2141); clicking the
       percentage still snaps back to fit. */
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const next = Math.min(
        2,
        Math.max(0.25, (controller.zoomVal || 1) + (e.deltaY < 0 ? 0.1 : -0.1)),
      );
      controller.setZoom("man", next, useDocStore.getState().settings);
      useUiStore.getState().setZoom("man", next);
    };
    scroller.current?.addEventListener("wheel", onWheel, { passive: false });

    const scrollEl = scroller.current;
    return () => {
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      window.removeEventListener("resize", onResize);
      scrollEl?.removeEventListener("wheel", onWheel);
      deckEl.removeEventListener("click", onShotClick);
      document.removeEventListener("keydown", onHistoryKey);
      unsub();
      detachHistory();
      controller.attachLiveEdit(null);
      live.detach();
      controllerHold.current = null;
      composeRef.current = null;
      controllerRef(null);
      controller.destroy();
    };
    // both callbacks must be referentially stable (the shell wraps them in useCallback([]))
  }, [controllerRef, onRendered]);

  /* Deterministic single boot composition: waits until StudioShell finishes
     registering user fonts and restoring the saved session from IndexedDB,
     avoiding the wasted empty-doc / fallback-font first compose race. */
  useEffect(() => {
    if (!docBooted) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    requestAnimationFrame(() => {
      if (cancelled) return;
      timer = setTimeout(() => {
        if (!cancelled) void composeRef.current?.(true);
      }, 0);
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [docBooted]);

  useEffect(() => {
    if (!shotMenu) return;
    const onDismiss = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShotMenu(null);
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("[data-shot-menu]")) setShotMenu(null);
    };
    window.addEventListener("keydown", onDismiss);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onDismiss);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [shotMenu]);

  return (
    <div
      ref={scroller}
      className="relative h-full min-h-0 overflow-auto bg-stone"
      data-preview-scroll=""
    >
      {!pressReady && (
        <div
          className="pointer-events-none absolute inset-0 flex flex-col items-center gap-4 py-6"
          aria-hidden="true"
        >
          <div className="skeleton-page" />
          <p className="font-mono text-ink-3 text-xs">setting type…</p>
        </div>
      )}
      <div ref={deck} className="mx-auto w-fit py-6" data-deck="" />
      {shotMenu && (
        <div
          data-shot-menu=""
          role="dialog"
          aria-label="Screenshot image options"
          className="absolute z-30 flex items-center gap-1 rounded-menu border border-rule bg-surface p-1 shadow-[var(--elev-m)]"
          style={{
            left: shotMenu.left,
            top: shotMenu.top,
            animation: "df-pop-in var(--dur) var(--ease)",
          }}
        >
          <button
            type="button"
            className="btn-tray"
            onClick={() => {
              targetShotIdx.current = shotMenu.idx;
              setShotMenu(null);
              shotInput.current?.click();
            }}
          >
            Replace image…
          </button>
          <button
            type="button"
            className="btn-tray text-danger hover:text-danger"
            onClick={() => {
              removeShotImage(shotMenu.idx);
              setShotMenu(null);
              toast("Removed figure image");
            }}
          >
            Remove
          </button>
        </div>
      )}
      <input
        ref={shotInput}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          const idx = targetShotIdx.current;
          targetShotIdx.current = null;
          if (!f || idx === null) return;
          try {
            await attachShotImage(idx, f);
            toast("Image attached to figure");
          } catch (err) {
            toast(err instanceof Error ? err.message : "Could not read image", "warn");
          }
        }}
      />
    </div>
  );
}

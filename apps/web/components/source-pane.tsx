"use client";
/* The source pane — CodeMirror 6 wearing the copy desk. Replaces the classic
   textarea with real editor machinery: markdown highlighting, proper undo,
   multiple cursors, and (stage 3) the search panel with counts and toggles. */
import { autocompletion, closeCompletion, completionKeymap } from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { Compartment, EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { handleImagePaste } from "@/components/image-tool";
import { findKeymap, toast } from "@/lib/find";
import { useFocusMode } from "@/lib/focus-mode";
import { htmlToMd } from "@/lib/html-to-md";
import { deskKeymap } from "@/lib/keymap";
import { flushActiveLiveEdit } from "@/lib/live-edit";
import { slashCompletions } from "@/lib/slash";
import { linkAround, tableFromTsv } from "@/lib/smart-paste";
import { consumeSplice, useDocStore } from "@/lib/store";

const deskTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "13.5px",
    backgroundColor: "transparent",
    color: "var(--tx)",
  },
  ".cm-content": {
    fontFamily: "var(--mono)",
    caretColor: "var(--pri)",
    padding: "16px 18px",
    lineHeight: "1.6",
  },
  ".cm-cursor": { borderLeftColor: "var(--pri)" },
  "&.cm-focused": { outline: "none" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "color-mix(in srgb, var(--pri) 18%, transparent)",
  },
  ".cm-line": { padding: "0" },
  ".cm-scroller": { overflow: "auto" },
  /* The slash menu wears the desk: a tray-coloured plate on the elevation
     scale, square corners, mono labels, one accent bar on the selection —
     never the browser's default listbox. */
  ".cm-tooltip.cm-tooltip-autocomplete": {
    border: "1px solid var(--line)",
    background: "var(--bg2)",
    borderRadius: "2px",
    boxShadow: "var(--elev-m)",
    overflow: "hidden",
  },
  ".cm-tooltip-autocomplete > ul": {
    fontFamily: "var(--mono)",
    fontSize: "12px",
    maxHeight: "18em",
  },
  ".cm-tooltip-autocomplete > ul > li": {
    padding: "5px 10px",
    color: "var(--tx2)",
    borderLeft: "2px solid transparent",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    background: "var(--bg3)",
    color: "var(--tx)",
    borderLeftColor: "var(--pri)",
  },
  ".cm-completionLabel": { color: "var(--tx)" },
  ".cm-completionDetail": {
    display: "block",
    marginTop: "1px",
    fontStyle: "normal",
    fontSize: "11px",
    color: "var(--tx3)",
  },
});

export function SourcePane({ viewRef }: { viewRef?: (v: EditorView | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Distinguishes store updates that originated here from external ones
  // (templates, file open) that must reset the editor content.
  const selfEdit = useRef(false);

  useEffect(() => {
    if (!host.current) return;
    const historyConf = new Compartment();
    const state = EditorState.create({
      doc: useDocStore.getState().source,
      extensions: [
        historyConf.of(history()),
        markdown(),
        placeholder("Write here — plain text with the DocForge dialect."),
        /* Slash commands (§8.1): `/table 3x4`, `/figure`, `/callout warning`
           — the dialect offering itself at the head of a line. Its keymap
           sits above the desk's so Enter takes the highlighted entry while
           the menu is open, and falls through to the editor when it isn't. */
        autocompletion({
          override: [slashCompletions],
          activateOnTyping: true,
          icons: false,
          defaultKeymap: false,
          aboveCursor: false,
        }),
        keymap.of(completionKeymap),
        deskKeymap, // Prec.high: Mod-b/i/u/e/k, Mod-1/2/3 heading toggles (I5)
        keymap.of([...findKeymap]), // Mod-f/h, F3/Shift-F3, Esc-closes-find — before defaults
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        deskTheme,
        EditorView.contentAttributes.of({
          "aria-label": "Manuscript source",
          tabindex: "0",
        }),
        /* Smart paste (§8.1). Four readings of one clipboard, tried in the
           order that leaves the fewest surprises, and every one of them
           undone by a single Ctrl+Z:
             1. an image becomes an attached, captioned figure;
             2. a URL dropped on selected text links that text;
             3. rich HTML (Word, a web page, a spreadsheet range) converts to
                Markdown behind the classic structure sniff (main.js:2292);
             4. a tab-separated block becomes a dialect table.
           Anything else lands exactly as it came. */
        EditorView.domEventHandlers({
          paste: (e, v) => {
            if (handleImagePaste(e, v)) return true;
            const { from, to } = v.state.selection.main;
            const text = e.clipboardData?.getData("text/plain") ?? "";
            /* Two transactions, and the second is isolated so it becomes its
               own undo step: the clipboard's own text lands first, then the
               reading of it replaces that text. One Ctrl+Z therefore returns
               what was actually copied, which is what the toast promises and
               what the paste before this one only claimed. */
            const apply = (insert: string, said: string) => {
              e.preventDefault();
              if (text) {
                v.dispatch({
                  changes: { from, to, insert: text },
                  selection: { anchor: from + text.length },
                  userEvent: "input.paste",
                });
                v.dispatch({
                  changes: { from, to: from + text.length, insert },
                  selection: { anchor: from + insert.length },
                  annotations: isolateHistory.of("before"),
                  userEvent: "input.paste",
                });
              } else {
                v.dispatch({
                  changes: { from, to, insert },
                  selection: { anchor: from + insert.length },
                  userEvent: "input.paste",
                });
              }
              toast(said);
              return true;
            };

            const linked = linkAround(text, v.state.sliceDoc(from, to));
            if (linked) return apply(linked, "Linked the selection — Ctrl+Z restores it");

            const html = e.clipboardData?.getData("text/html");
            if (html && /<(h[1-6]|p|li|table|b|strong|em|i|a)\b/i.test(html)) {
              const md = htmlToMd(html);
              if (md) return apply(md, "Pasted as Markdown — Ctrl+Z restores the raw text");
            }

            const table = tableFromTsv(text);
            if (table) return apply(table, "Pasted as a table — Ctrl+Z restores the raw text");
            return false;
          },
        }),
        EditorView.lineWrapping,
        // Classic editor-focus call site: the source pane must never act on a
        // source the manuscript hasn't written yet.
        EditorView.domEventHandlers({
          focus: () => {
            flushActiveLiveEdit();
          },
          blur: (_e, v) => {
            closeCompletion(v); // a menu must never outlive the caret that opened it
            return false;
          },
        }),
        /* Typewriter scrolling (§8.1 "focus & flow"), armed only in focus
           mode: the line being written stays near the middle of the pane
           instead of crawling to the bottom edge. Off elsewhere, because
           moving the text under a reader who did not ask for it is worse
           than a caret near the foot. */
        EditorView.updateListener.of((u) => {
          if (!useFocusMode.getState().on) return;
          if (!u.docChanged && !u.selectionSet) return;
          const head = u.state.selection.main.head;
          const line = u.view.lineBlockAt(head);
          const box = u.view.scrollDOM;
          const target = line.top - box.clientHeight / 2 + line.height / 2;
          const max = box.scrollHeight - box.clientHeight;
          const want = Math.max(0, Math.min(max, target));
          if (Math.abs(box.scrollTop - want) > 8) box.scrollTop = want;
        }),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return;
          selfEdit.current = true;
          useDocStore.getState().setSource(u.state.doc.toString());
          selfEdit.current = false;
        }),
      ],
    });
    const v = new EditorView({ state, parent: host.current });
    view.current = v;
    viewRef?.(v);

    const unsub = useDocStore.subscribe((s, prev) => {
      if (selfEdit.current) return;
      const switchedDoc = s.docEpoch !== prev.docEpoch;
      if (!switchedDoc && (s.source === prev.source || v.state.doc.toString() === s.source)) {
        return;
      }
      /* Document loads/switches (restoreSession, switchTo, createDocument)
         reset the CodeMirror history compartment and skip recording a transition
         from "" so pressing Ctrl+Z right after boot never wipes the document. */
      if (switchedDoc) {
        if (v.state.doc.toString() !== s.source) {
          v.dispatch({
            changes: { from: 0, to: v.state.doc.length, insert: s.source },
            effects: historyConf.reconfigure([]),
            annotations: Transaction.addToHistory.of(false),
          });
        } else {
          v.dispatch({ effects: historyConf.reconfigure([]) });
        }
        v.dispatch({ effects: historyConf.reconfigure(history()) });
        return;
      }
      /* A live-edit or docHistory splice arrives as a minimal change so the
         editor keeps its own caret and scroll. */
      const splice = consumeSplice();
      if (
        splice &&
        v.state.doc.toString() === prev.source &&
        prev.source.slice(0, splice.from) + splice.insert + prev.source.slice(splice.to) ===
          s.source
      ) {
        v.dispatch({ changes: { from: splice.from, to: splice.to, insert: splice.insert } });
        return;
      }
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: s.source },
        annotations: Transaction.addToHistory.of(false),
      });
    });

    let cancelled = false;
    if (typeof document !== "undefined" && "fonts" in document) {
      void document.fonts.ready.then(() => {
        if (!cancelled) v.requestMeasure();
      });
    }

    return () => {
      cancelled = true;
      unsub();
      viewRef?.(null);
      v.destroy();
      view.current = null;
    };
  }, [viewRef]);

  return <div ref={host} className="h-full min-h-0 overflow-hidden bg-tray" />;
}

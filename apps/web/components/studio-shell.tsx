"use client";
/* The studio shell — the whole desk assembled: masthead, toolbar, source
   galley, the stone, settings drawer, templates, find, palette, outline,
   help, toasts, persistence and the ports of exit. */
import { EditorView } from "@codemirror/view";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { captionForFile, insertFigure, processImageFile } from "@/lib/attachments";
import { importReport, mergeDefinitions } from "@/lib/bibliography";
import { downloadBlob, exportDocx, exportHtml, exportPdf } from "@/lib/exports";
import { toast, useFindStore } from "@/lib/find";
import { useFocusMode, useMobilePane } from "@/lib/focus-mode";
import { invalidateFontProbeCache } from "@/lib/font-probe";
import { importFile, isHeavyImport } from "@/lib/imports";
import { armLaunchQueue, consumeSharedPayload, sharedToMarkdown } from "@/lib/launch-files";
import { flushActiveLiveEdit } from "@/lib/live-edit";
import { armAutosave, persistNow, restoreSession } from "@/lib/persistence";
import type { PreviewController } from "@/lib/preview-controller";
import {
  forgetOpenFile,
  openFileName,
  openWithPicker,
  parseProject,
  saveDocumentFile,
} from "@/lib/project-file";
import { consumeStudioFromReader, stashReadPayload } from "@/lib/read-handoff";
import type { Settings } from "@/lib/settings";
import { useDocStore, useUiStore } from "@/lib/store";
import type { TemplateDocument } from "@/lib/templates";
import { resolveTemplate, TEMPLATES } from "@/lib/templates";
import { useUserFonts } from "@/lib/user-fonts";
import { armVersionSnapshots, snapshot } from "@/lib/versions";
import { adoptRememberedDocument, useWorkspace } from "@/lib/workspace";
import { anyDialogOpen, CommandPalette } from "./command-palette";
import { DocumentsMenu } from "./documents-menu";
import { DropZone } from "./drop-zone";
import { EmptyState } from "./empty-state";
import { EquationPalette } from "./equation-palette";
import { FindBar, ToastRack } from "./find-bar";
import { FirstRun } from "./first-run";
import { HelpDialog } from "./help-dialog";
import { LintBadge, LintPanel } from "./lint-panel";
import { OutlinePanel, useRenderTick } from "./outline-panel";
import { stashBenchFile } from "./pdf-bench";
import { PreviewDeck } from "./preview-deck";
import { SettingsDrawer, useSettingsDrawer } from "./settings-drawer";
import { SoundControl } from "./sound-control";
import { SourcePane } from "./source-pane";
import { TemplatesMenu } from "./templates-menu";
import { FormatToolbar } from "./toolbar";
import { VersionPanel } from "./version-panel";
import { WritingMeter } from "./writing-meter";
import { ZoomCluster } from "./zoom-cluster";

const SPLIT_KEY = "docforge.split";
const MIN_SPLIT = 22;
const MAX_SPLIT = 65;
const clampSplit = (v: number) => Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, Math.round(v * 10) / 10));

function MastheadTitle() {
  const title = useDocStore((s) => s.settings.title);
  return (
    <button
      type="button"
      className="min-w-0 max-w-64 truncate text-[13px] text-ink-2 hover:text-ink"
      title="Edit title and cover fields"
      onClick={() => useSettingsDrawer.getState().openDrawer("title")}
    >
      {(title as string) || "Untitled document"}
    </button>
  );
}

function MastheadSettingsButton() {
  const settingsOpen = useSettingsDrawer((s) => s.open);
  return (
    <button
      type="button"
      className="btn-quiet"
      aria-expanded={settingsOpen}
      onClick={() => useSettingsDrawer.getState().toggle()}
    >
      Settings
    </button>
  );
}

function MastheadThemeButton() {
  const theme = useUiStore((s) => s.theme);
  const toggleTheme = useUiStore((s) => s.toggleTheme);
  return (
    <button
      type="button"
      onClick={toggleTheme}
      className="btn-quiet"
      aria-pressed={theme === "dark"}
    >
      {theme === "dark" ? "Day desk" : "Night shift"}
    </button>
  );
}

function PageStatus() {
  const pageInfo = useUiStore((s) => s.pageInfo);
  const busy = useUiStore((s) => s.busy);
  return (
    <output aria-live="polite" className="tabular-nums">
      {busy && !pageInfo ? "composing…" : pageInfo || "—"}
    </output>
  );
}

function MobileTabs() {
  const mobilePane = useMobilePane((s) => s.pane);
  return (
    <fieldset data-mobile-tabs="" className="m-0 border-0 p-0" aria-label="Pane">
      <button
        type="button"
        aria-pressed={mobilePane === "source"}
        onClick={() => useMobilePane.getState().setPane("source")}
      >
        Source
      </button>
      <button
        type="button"
        aria-pressed={mobilePane === "preview"}
        onClick={() => useMobilePane.getState().setPane("preview")}
      >
        Preview
      </button>
    </fieldset>
  );
}

function FooterZoom({ onStep, onFit }: { onStep: (delta: number) => void; onFit: () => void }) {
  const zoomPct = useUiStore((s) => s.zoomPct);
  return <ZoomCluster pct={zoomPct} onStep={onStep} onFit={onFit} />;
}

function OutlineDrawer({ deck, onClose }: { deck: HTMLElement | null; onClose: () => void }) {
  const renderTick = useRenderTick((s) => s.tick);
  return <OutlinePanel deck={deck} refreshKey={renderTick} onClose={onClose} />;
}

export function StudioShell() {
  const [view, setView] = useState<EditorView | null>(null);
  const [controller, setController] = useState<PreviewController | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [lintOpen, setLintOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const [pdfPending, setPdfPending] = useState<File | null>(null);
  const [savedStamp, setSavedStamp] = useState<string>("");
  /* Mirrors project-file.ts's open target so the desk can name the file a
     Save would overwrite; that module stays the single source of truth. */
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [splitPct, setSplitPct] = useState(42);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const deskRef = useRef<HTMLElement>(null);
  const router = useRouter();

  const findOpen = useFindStore((s) => s.open);

  /* ---------------- boot: coordinated single startup before first compose ---------------- */
  useEffect(() => {
    try {
      const savedSplit = Number(localStorage.getItem(SPLIT_KEY));
      if (savedSplit >= MIN_SPLIT && savedSplit <= MAX_SPLIT) setSplitPct(savedSplit);
    } catch {}
    try {
      if (localStorage.getItem("docforge.ui.theme") === "dark") {
        useUiStore.setState({ theme: "dark" });
      }
    } catch {}
    return () => {
      useUiStore.getState().setDocBooted(false);
      useFocusMode.getState().set(false);
    };
  }, []);

  /* ---------------- undoable whole-document replace (ledger I7) ---------------- */
  const applyWithUndo = useCallback(
    (
      label: string,
      doc: { source: string; settings: Settings; attachments?: Record<string, unknown> },
    ) => {
      const s = useDocStore.getState();
      const snap = {
        source: s.source,
        settings: s.settings,
        attachments: s.attachments,
        accentTouched: s.accentTouched,
      };
      /* Whatever file was open on disk no longer holds THIS document — the
         open-in-place road re-adopts its handle right after this call, and
         nothing else may inherit it (a template must never be saved over the
         reader's manuscript). */
      forgetOpenFile();
      setOpenFile(null);
      s.replaceDocument(doc, "settings-instant");
      toast(`Loaded “${label}”`, "info", 6000, {
        label: "Undo",
        onClick: () => {
          useDocStore.getState().replaceDocument(
            {
              source: snap.source,
              settings: snap.settings,
              attachments: snap.attachments,
            },
            "settings-instant",
          );
          useDocStore.setState({ accentTouched: snap.accentTouched });
        },
      });
    },
    [],
  );
  /* The destructive-replace killer (§8.1): anything that arrives whole — a
     template, an imported file, a project — opens as ITS OWN document, and
     what you were writing stays where it was. The one exception is a blank
     desk, which would otherwise leave an empty document behind for every
     template a reader tries. */
  const openAsDocument = useCallback(
    async (
      label: string,
      doc: { source: string; settings: Settings; attachments?: Record<string, unknown> },
    ) => {
      const live = useDocStore.getState();
      if (!live.source.trim()) {
        applyWithUndo(label, doc);
        return;
      }
      await useWorkspace.getState().create({
        source: doc.source,
        settings: doc.settings,
        attachments: doc.attachments,
        title: (doc.settings.title as string) || label,
      });
      setOpenFile(openFileName());
      toast(`Opened “${label}” as a new document — your other work is untouched`, "info", 6000);
    },
    [applyWithUndo],
  );

  const handleTemplate = useCallback(
    ({ label, source, settings }: TemplateDocument) =>
      void openAsDocument(label, { source, settings }),
    [openAsDocument],
  );

  /* ---------------- save / open / new ---------------- */
  const saveLocal = useCallback(async () => {
    try {
      const at = await persistNow();
      setSavedStamp(new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
      toast("Saved on this device — export or Save project for a file", "info", 2600);
    } catch {
      toast("Local save failed — storage may be blocked here", "warn");
    }
  }, []);

  const saveProject = useCallback(async () => {
    flushActiveLiveEdit();
    const s = useDocStore.getState();
    try {
      const out = await saveDocumentFile({
        source: s.source,
        settings: s.settings,
        attachments: s.attachments,
      });
      setOpenFile(openFileName());
      toast(
        out.how === "in-place"
          ? `Saved to “${out.name}”`
          : out.how === "saved"
            ? `Project saved as “${out.name}” — Save writes straight back now`
            : "Project downloaded",
      );
    } catch (e) {
      if ((e as DOMException)?.name !== "AbortError") toast("Project save failed", "warn");
    }
  }, []);

  const openProjectFile = useCallback(
    async (file: File): Promise<boolean> => {
      try {
        const doc = parseProject(await file.text());
        await openAsDocument(file.name.replace(/\.docforge\.json$|\.json$/i, ""), doc);
        return true;
      } catch (e) {
        toast(e instanceof Error ? e.message : "That file did not open", "warn", 5000);
        return false;
      }
    },
    [openAsDocument],
  );

  const newDocument = useCallback(() => {
    void useWorkspace
      .getState()
      .create({ source: "" })
      .then(() => toast("New document started — your other documents are untouched", "info", 4500));
  }, []);

  /* ---------------- ports of entry: one handler for Open and the drop zone ---------------- */
  /* Resolves true when the document was REPLACED — the open-in-place road
     only adopts a file handle for a load that actually took. */
  const convertFile = useCallback(
    async (f: File): Promise<boolean> => {
      if (isHeavyImport(f.name)) toast(`Reading “${f.name}”…`, "info", 1800);
      const res = await importFile(f);
      if (res.error) {
        toast(res.error, "warn", 5000);
        return false;
      }
      if (res.project) return openProjectFile(f);
      /* A reference library is an ADDITION: the entries merge into the
         manuscript's own bibliography lines, the document keeps its text, and
         a key the reader has already defined by hand is never overwritten. */
      if (res.definitions) {
        const s = useDocStore.getState();
        const merged = mergeDefinitions(s.source, res.definitions);
        if (merged.added.length === 0) {
          toast(`Every reference in “${f.name}” was already defined here`, "info", 5000);
          return false;
        }
        s.setSource(merged.source);
        toast(importReport(merged, merged.source), "info", 6000);
        return false; // the document was extended, not replaced
      }
      if (res.image) {
        try {
          const key = await processImageFile(res.image);
          if (view) insertFigure(view, key, captionForFile(res.image.name));
          toast("Image added as a figure");
        } catch {
          toast("Could not read that image", "warn");
        }
        return false;
      }
      if (res.source != null) {
        const title = f.name.replace(/\.[a-z0-9]+$/i, "");
        await openAsDocument(f.name, {
          source: res.source,
          settings: { ...useDocStore.getState().settings, title } as Settings,
          attachments: res.attachments ?? {},
        });
        for (const w of res.warnings ?? []) toast(w, "warn", 5000);
        return true;
      }
      return false;
    },
    [view, openAsDocument, openProjectFile],
  );

  /* A PDF has two roads (classic parity): edit it in place on the bench, or
     convert it to a manuscript. Ask before doing either. */
  const handleImport = useCallback(
    async (f: File): Promise<boolean> => {
      if (/\.pdf$/i.test(f.name)) {
        setPdfPending(f);
        return false; // the dialog decides; nothing is loaded yet
      }
      return convertFile(f);
    },
    [convertFile],
  );

  /** Several files, one at a time and awaited: each opens its own document,
      and two of those racing would interleave a save with a create and lose a
      manuscript. A batch is a queue, not a stampede (§8.4). */
  const importMany = useCallback(
    async (files: File[]) => {
      let opened = 0;
      for (const f of files) {
        if (await handleImport(f)) opened++;
      }
      if (files.length > 1) {
        toast(`${files.length} files read — ${opened} opened as documents`, "info", 5000);
      }
    },
    [handleImport],
  );

  /* The Open door, Phase 5: where the browser can hand back a writable handle
     the file opens IN PLACE — the same file the next Save writes back to —
     and everywhere else the hidden `<input type=file>` does what it always
     did. A cancelled picker is not an error; a broken one falls back. */
  const doOpen = useCallback(async () => {
    try {
      const picked = await openWithPicker();
      if (!picked) {
        fileInput.current?.click();
        return;
      }
      if (await handleImport(picked.file)) {
        picked.adopt();
        setOpenFile(openFileName());
      }
    } catch (e) {
      if ((e as DOMException)?.name === "AbortError") return;
      fileInput.current?.click();
    }
  }, [handleImport]);

  /* Keep masthead open-file badge in sync whenever DocumentsMenu switches,
     creates, duplicates, or deletes a document (forgetOpenFile runs inside). */
  const docEpoch = useDocStore((s) => s.docEpoch);
  useEffect(() => {
    if (docEpoch >= 0) setOpenFile(openFileName());
  }, [docEpoch]);

  /* Keep latest callbacks in refs so the boot/share_target effect runs ONCE
     and never gets torn down after scrubing ?title=&text=&url= from the URL. */
  const handleImportRef = useRef(handleImport);
  handleImportRef.current = handleImport;
  const openAsDocumentRef = useRef(openAsDocument);
  openAsDocumentRef.current = openAsDocument;

  /* Unified deterministic startup + OS launch/share queue: restores user fonts
     and IndexedDB session BEFORE PreviewDeck composes once, and ensures an
     incoming Web Share payload lands after restoreSession instead of racing it. */
  useEffect(() => {
    let cancelled = false;
    let disarmAutosave = () => {};
    let disarmVersions = () => {};
    const shared = consumeSharedPayload();
    adoptRememberedDocument();
    (async () => {
      try {
        const [, restored] = await Promise.all([
          useUserFonts.getState().refresh(),
          restoreSession(),
        ]);
        if (cancelled) return;
        const fromReader = consumeStudioFromReader();
        if (fromReader) {
          await openAsDocumentRef.current(fromReader.title || "OCR transcript", {
            source: fromReader.source,
            settings: { ...useDocStore.getState().settings, title: fromReader.title } as Settings,
          });
        } else if (shared) {
          await openAsDocumentRef.current(shared.title || "Shared text", {
            source: sharedToMarkdown(shared),
            settings: { ...useDocStore.getState().settings, title: shared.title } as Settings,
          });
        } else if (!restored && !useDocStore.getState().source) {
          const t = resolveTemplate("welcome");
          useDocStore.getState().replaceDocument({ source: t.source, settings: t.settings });
        }
        if (cancelled) return;
        await useWorkspace.getState().refresh();
        if (cancelled) return;
        disarmAutosave = armAutosave((at) =>
          setSavedStamp(
            new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          ),
        );
        disarmVersions = armVersionSnapshots();
      } finally {
        if (!cancelled) useUiStore.getState().setDocBooted(true);
      }
    })();
    const disarmLaunch = armLaunchQueue(async (file) => {
      const loaded = await handleImportRef.current(file);
      if (loaded) setOpenFile(openFileName());
      return loaded;
    });
    if (typeof document !== "undefined" && "fonts" in document) {
      void document.fonts.ready.then(() => {
        if (!cancelled) invalidateFontProbeCache();
      });
    }
    return () => {
      cancelled = true;
      disarmAutosave();
      disarmVersions();
      disarmLaunch();
    };
  }, []);

  const jumpToLine = useCallback(
    (n: number) => {
      if (!view) return;
      const line = view.state.doc.line(Math.max(1, Math.min(n, view.state.doc.lines)));
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: "start", yMargin: 80 }),
      });
      view.focus();
    },
    [view],
  );

  /* ---------------- exports ---------------- */
  const doExportDocx = useCallback(async () => {
    if (!controller) return;
    setExporting(true);
    try {
      await exportDocx(
        controller,
        useDocStore.getState().settings,
        useDocStore.getState().attachments,
      );
      toast("Word file downloaded — click “Yes” if Word asks to update fields");
    } catch (e) {
      console.error("[DocForge] docx failed", e);
      toast("Word export failed — nothing was lost; try again", "warn");
    } finally {
      setExporting(false);
    }
  }, [controller]);

  /* One file that carries the document, its stylesheet and its typefaces —
     openable anywhere, forever, with no DocForge involved (§8.4). */
  const doExportHtml = useCallback(async () => {
    const s = useDocStore.getState();
    try {
      const name = await exportHtml(s.settings, s.source, s.attachments);
      toast(`${name} downloaded — a single page carrying its own fonts and styles`, "info", 5000);
    } catch (e) {
      console.error("[DocForge] html export failed", e);
      toast("HTML export failed — nothing was lost; try again", "warn");
    }
  }, []);

  const doExportMd = useCallback(() => {
    flushActiveLiveEdit();
    const s = useDocStore.getState();
    const name = `${
      ((s.settings.title as string) || "document")
        .replace(/[^\w-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "document"
    }.md`;
    downloadBlob(new Blob([s.source], { type: "text/markdown" }), name);
    toast("Markdown downloaded");
  }, []);

  const doExportPdf = useCallback(() => {
    if (!controller) return;
    toast(
      "In the print dialog: destination “Save as PDF” · untick “Headers and footers”",
      "info",
      8000,
    );
    requestAnimationFrame(() => {
      void exportPdf(controller, useDocStore.getState().settings).catch(() => {
        toast("Printing is blocked here — try the browser menu", "warn");
      });
    });
  }, [controller]);

  /* ---------------- shell keyboard ---------------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        useFocusMode.getState().toggle();
        return;
      }
      const k = e.key.toLowerCase();
      if (mod && k === "k") {
        // In the editor Ctrl+K belongs to link insertion (deskKeymap wins there);
        // the palette answers everywhere else.
        if ((e.target as HTMLElement)?.closest?.(".cm-editor")) return;
        e.preventDefault();
        setPaletteOpen((o) => (o ? false : anyDialogOpen() ? o : true));
      } else if (mod && k === "s") {
        e.preventDefault();
        void saveLocal();
      } else if (mod && k === "p") {
        // Ctrl+P = the pre-flighted PDF export, not the browser's raw print
        e.preventDefault();
        doExportPdf();
      } else if (mod && k === "/") {
        e.preventDefault();
        if (!helpOpen && anyDialogOpen()) return;
        setHelpOpen((o) => !o);
      } else if (mod && (k === "f" || k === "h")) {
        // fallback when focus is outside the editor; the CM keymap handles inside
        const inEditor = (e.target as HTMLElement)?.closest?.(".cm-editor");
        if (!inEditor) {
          e.preventDefault();
          useFindStore.getState().setOpen(true, k === "h");
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [helpOpen, saveLocal, doExportPdf]);

  const openReadAloud = useCallback(() => {
    flushActiveLiveEdit();
    const { source, settings } = useDocStore.getState();
    const rendered = controller?.lastContentEl?.innerText?.trim() || "";
    stashReadPayload({
      kind: "text",
      title: settings.title || openFileName() || "Current document",
      text: rendered || source,
      source,
    });
    router.push("/read");
  }, [controller, router]);

  /* ---------------- palette commands (recomputed on open or callback change) ---------------- */
  const commands = useMemo(() => {
    if (!paletteOpen) return [];
    const focusOn = useFocusMode.getState().on;
    const theme = useUiStore.getState().theme;
    return [
      { group: "Actions", label: "Export Word document", hint: "one click", run: doExportDocx },
      { group: "Actions", label: "Export PDF", hint: "print route", run: doExportPdf },
      { group: "Actions", label: "Export Markdown", hint: ".md source", run: doExportMd },
      {
        group: "Actions",
        label: "Equation symbols…",
        hint: "search by what it does",
        run: () => setSymbolsOpen(true),
      },
      {
        group: "Actions",
        label: "Export standalone HTML",
        hint: "one shareable file",
        run: () => void doExportHtml(),
      },
      { group: "Actions", label: "Save on this device", hint: "Ctrl+S", run: saveLocal },
      { group: "Actions", label: "Save project file", hint: ".docforge.json", run: saveProject },
      { group: "Actions", label: "Open project…", run: () => void doOpen() },
      { group: "Actions", label: "New document", run: newDocument },
      {
        group: "Actions",
        label: "Version history…",
        hint: "restore an earlier state",
        run: () => setVersionsOpen(true),
      },
      {
        group: "Actions",
        label: "Save a checkpoint",
        hint: "a named point to come back to",
        run: () => {
          void snapshot("manual").then((v) =>
            toast(
              v ? "Checkpoint saved — find it in Version history" : "Nothing to check point yet",
              v ? "info" : "warn",
            ),
          );
        },
      },
      {
        group: "Actions",
        label: "Find in source",
        hint: "Ctrl+F",
        run: () => useFindStore.getState().setOpen(true, false),
      },
      {
        group: "Actions",
        label: "Replace in source",
        hint: "Ctrl+H",
        run: () => useFindStore.getState().setOpen(true, true),
      },
      {
        group: "Actions",
        label: outlineOpen ? "Hide outline" : "Show outline",
        run: () => setOutlineOpen((o) => !o),
      },
      {
        group: "Actions",
        label: focusOn ? "Leave focus mode" : "Focus mode — the writer and the page",
        hint: "Ctrl+Shift+Enter",
        run: () => useFocusMode.getState().toggle(),
      },
      {
        group: "Actions",
        label: lintOpen ? "Hide document checks" : "Document checks",
        run: () => setLintOpen((o) => !o),
      },
      {
        group: "Actions",
        label: "Open the PDF bench",
        hint: "/pdf",
        run: () => router.push("/pdf"),
      },
      {
        group: "Actions",
        label: "Read aloud (PaceReader)",
        hint: "/read",
        run: openReadAloud,
      },
      {
        group: "Actions",
        label: "Import a file…",
        hint: "docx · pdf · xlsx · epub …",
        run: () => void doOpen(),
      },
      {
        group: "Actions",
        label: theme === "dark" ? "Day desk" : "Night shift",
        run: () => useUiStore.getState().toggleTheme(),
      },
      {
        group: "Actions",
        label: "Zoom to fit",
        run: () => controller?.setZoom("fit", controller.zoomVal, useDocStore.getState().settings),
      },
      { group: "Actions", label: "Keyboard help", hint: "Ctrl+/", run: () => setHelpOpen(true) },
      ...Object.entries(TEMPLATES).map(([id, t]) => ({
        group: "Templates",
        label: t.label,
        hint: t.desc,
        run: () => handleTemplate(resolveTemplate(id as Parameters<typeof resolveTemplate>[0])),
      })),
      {
        group: "Settings",
        label: "Open settings",
        run: () => useSettingsDrawer.getState().openDrawer(),
      },
      {
        group: "Settings",
        label: "Edit title & cover fields",
        run: () => useSettingsDrawer.getState().openDrawer("title"),
      },
    ];
  }, [
    paletteOpen,
    doExportDocx,
    doExportPdf,
    doExportMd,
    doExportHtml,
    saveLocal,
    saveProject,
    doOpen,
    newDocument,
    outlineOpen,
    lintOpen,
    controller,
    router,
    handleTemplate,
    openReadAloud,
  ]);

  const zoom = useCallback(
    (delta: number) => {
      if (!controller) return;
      const next = Math.min(2, Math.max(0.25, (controller.zoomVal || 1) + delta));
      controller.setZoom("man", next, useDocStore.getState().settings);
    },
    [controller],
  );
  const zoomFit = useCallback(
    () => controller?.setZoom("fit", controller.zoomVal, useDocStore.getState().settings),
    [controller],
  );

  const commitSplit = useCallback(
    (pct: number) => {
      const clamped = clampSplit(pct);
      setSplitPct(clamped);
      deskRef.current?.style.setProperty("--df-split", `${clamped}%`);
      try {
        localStorage.setItem(SPLIT_KEY, String(clamped));
      } catch {}
      if (controller?.zoomMode === "fit") {
        requestAnimationFrame(() => controller.applyZoom(useDocStore.getState().settings));
      }
    },
    [controller],
  );

  const onSplitPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const desk = deskRef.current;
      if (!desk) return;
      e.preventDefault();
      setDraggingSplit(true);
      let latest = splitPct;
      const onMove = (mv: PointerEvent) => {
        const rect = desk.getBoundingClientRect();
        if (rect.width <= 0) return;
        latest = clampSplit(((mv.clientX - rect.left) / rect.width) * 100);
        desk.style.setProperty("--df-split", `${latest}%`);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        setDraggingSplit(false);
        commitSplit(latest);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [splitPct, commitSplit],
  );

  const onRendered = useCallback(() => useRenderTick.getState().bump(), []);
  const controllerRef = useCallback((c: PreviewController | null) => setController(c), []);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-shell="">
      {/* masthead — quiet editorial single hairline with vermilion dot */}
      <header
        data-chrome=""
        className="flex items-center gap-x-3 gap-y-1 border-b border-line bg-desk px-3 py-2 min-[900px]:flex-wrap min-[900px]:px-4"
      >
        <Link
          href="/"
          className="inline-flex shrink-0 items-center gap-2 font-display text-[19px] font-bold tracking-tight text-ink"
        >
          <span className="h-[7px] w-[7px] rounded-full bg-press" aria-hidden="true" />
          DocForge
        </Link>
        <div className="hidden min-w-0 items-center gap-3 min-[900px]:flex">
          <MastheadTitle />
          {openFile ? (
            <span
              className="max-w-48 truncate font-mono text-[11.5px] text-ink-3"
              title={`Save writes straight back to “${openFile}”`}
            >
              {openFile}
            </span>
          ) : null}
          {/* The autosave stamp is also the door to the timeline: the moment a
              reader wonders "when was that saved?" is the moment they want the
              earlier states (§8.1). */}
          <button
            type="button"
            className="shrink-0 font-mono text-[11.5px] text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
            onClick={() => setVersionsOpen(true)}
            title="Version history — earlier states of this document"
          >
            <span aria-live="polite">{savedStamp ? `saved ${savedStamp}` : "history"}</span>
          </button>
        </div>

        {/* Desktop controls (>=900px) */}
        <div className="ml-auto hidden flex-wrap items-center gap-2 min-[900px]:flex">
          <DocumentsMenu />
          <TemplatesMenu onApply={handleTemplate} />
          <fieldset
            aria-label="Project"
            className="m-0 flex items-center gap-px rounded-desk border border-line bg-surface p-0.5"
          >
            <button
              type="button"
              className="btn-tray"
              onClick={() => void doOpen()}
              title="Open a document or project file"
            >
              Open
            </button>
            <button
              type="button"
              className="btn-tray"
              onClick={saveProject}
              title={
                openFile
                  ? `Save straight back to “${openFile}”`
                  : "Save a .docforge.json project file"
              }
            >
              Save
            </button>
            <button type="button" className="btn-tray" onClick={newDocument}>
              New
            </button>
          </fieldset>
          <span className="h-4 w-px bg-line" aria-hidden />
          <button type="button" className="btn-ghost" onClick={doExportPdf}>
            PDF
          </button>
          <button
            type="button"
            onClick={doExportDocx}
            disabled={exporting}
            className="rounded-desk bg-press px-3 py-1.5 font-mono text-[11.5px] font-semibold uppercase tracking-[0.08em] text-press-ink transition-colors duration-[160ms] ease-desk hover:bg-press-hover disabled:opacity-60"
          >
            {exporting ? "Exporting…" : "Export Word"}
          </button>
          <span className="h-4 w-px bg-line" aria-hidden />
          <MastheadSettingsButton />
          <Link href="/pdf" className="btn-quiet" title="Edit an existing PDF in place">
            Bench
          </Link>
          <button
            type="button"
            className="btn-quiet"
            onClick={openReadAloud}
            title="Read this document or a PDF / handwritten note aloud (PaceReader)"
          >
            Read
          </button>
          <button type="button" className="btn-quiet" onClick={() => setHelpOpen(true)}>
            Help
          </button>
          <SoundControl />
          <MastheadThemeButton />
        </div>

        {/* Compact mobile bar (<900px) — single 52px row instead of 4 wrapped lines */}
        <div className="ml-auto flex shrink-0 items-center gap-1.5 min-[900px]:hidden">
          <SoundControl />
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
              <button type="button" className="btn-ghost" aria-label="Studio menu">
                Menu
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={6}
                className="z-[60] min-w-[210px] rounded-menu border border-line bg-tray p-1.5 text-[13px] shadow-[var(--elev-m)]"
              >
                <DropdownMenu.Item
                  onSelect={() => setPaletteOpen(true)}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  Commands &amp; templates…
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() => void doOpen()}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  Open file…
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={saveProject}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  Save project
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={newDocument}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  New document
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() => setVersionsOpen(true)}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  {savedStamp ? `History (saved ${savedStamp})` : "Version history"}
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="my-1 h-px bg-line" />
                <DropdownMenu.Item
                  onSelect={doExportPdf}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  Print / Save PDF
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() => useSettingsDrawer.getState().openDrawer()}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  Settings
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() => router.push("/pdf")}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  PDF Bench
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={openReadAloud}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  Read aloud (PaceReader)
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() => setHelpOpen(true)}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  Keyboard help
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="my-1 h-px bg-line" />
                <DropdownMenu.Item
                  onSelect={() => useUiStore.getState().toggleTheme()}
                  className="cursor-pointer rounded-desk px-3 py-2 text-ink outline-none data-highlighted:bg-surface"
                >
                  Switch Day / Night
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <button
            type="button"
            onClick={doExportDocx}
            disabled={exporting}
            className="rounded-desk bg-press px-2.5 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.07em] text-press-ink transition-colors duration-[160ms] ease-desk hover:bg-press-hover disabled:opacity-60"
          >
            {exporting ? "…" : "Export"}
          </button>
        </div>
      </header>

      {/* the desk: source galley left, draggable split handle, the stone right */}
      <main
        ref={deskRef}
        className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] min-[900px]:grid-cols-[minmax(280px,var(--df-split,42%))_1px_minmax(0,1fr)]"
        style={{ "--df-split": `${splitPct}%` } as CSSProperties}
        data-desk=""
      >
        <section aria-label="Source" data-chrome="" className="flex min-h-0 min-w-0 flex-col">
          <FormatToolbar view={view} onSymbols={() => setSymbolsOpen(true)} />
          <FindBar
            view={view}
            open={findOpen}
            onOpenChange={(o) => useFindStore.getState().setOpen(o)}
          />
          <div className="relative min-h-0 flex-1">
            <SourcePane viewRef={setView} />
            <LintPanel open={lintOpen} onOpenChange={setLintOpen} onJump={jumpToLine} />
          </div>
        </section>
        <hr
          aria-orientation="vertical"
          aria-label="Resize source and preview panes"
          aria-valuemin={MIN_SPLIT}
          aria-valuemax={MAX_SPLIT}
          aria-valuenow={Math.round(splitPct)}
          tabIndex={0}
          data-split-handle=""
          data-dragging={draggingSplit ? "true" : undefined}
          className="m-0 h-full border-0"
          onPointerDown={onSplitPointerDown}
          onDoubleClick={() => commitSplit(42)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              commitSplit(splitPct - 2);
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              commitSplit(splitPct + 2);
            }
          }}
        />
        <section aria-label="Preview" className="relative min-h-0 min-w-0">
          <PreviewDeck controllerRef={controllerRef} onRendered={onRendered} />
          <EmptyState
            onWrite={() => {
              useMobilePane.getState().setPane("source");
              view?.focus();
            }}
            onTemplates={() => setPaletteOpen(true)}
            onOpen={() => void doOpen()}
          />
          {outlineOpen && (
            <OutlineDrawer deck={controller?.deck ?? null} onClose={() => setOutlineOpen(false)} />
          )}
        </section>
      </main>

      {/* the wire ticker */}
      <footer
        data-chrome=""
        className="flex items-center gap-3 border-t border-line bg-surface px-3 py-1 font-mono text-xs text-ink-2 min-[900px]:gap-4 min-[900px]:px-4"
      >
        <MobileTabs />
        <PageStatus />
        <button
          type="button"
          className="hover:text-ink"
          aria-expanded={outlineOpen}
          onClick={() => setOutlineOpen((o) => !o)}
        >
          Outline
        </button>
        <LintBadge expanded={lintOpen} onClick={() => setLintOpen((o) => !o)} />
        <WritingMeter />
        <div className="ml-auto">
          <FooterZoom onStep={zoom} onFit={zoomFit} />
        </div>
      </footer>

      {/* surfaces */}
      <SettingsDrawer />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} commands={commands} />
      <HelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <EquationPalette open={symbolsOpen} onOpenChange={setSymbolsOpen} view={view} />
      <VersionPanel
        open={versionsOpen}
        onOpenChange={setVersionsOpen}
        onRestore={(label, doc) => applyWithUndo(label, doc)}
      />
      <FirstRun />
      {/* the classic edit-or-convert ask for an incoming PDF — Radix AlertDialog for Esc, focus trap, and Mod-K coordination */}
      <AlertDialog.Root
        open={pdfPending !== null}
        onOpenChange={(open) => {
          if (!open) setPdfPending(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay data-df-motion="fade" className="fixed inset-0 z-[70] bg-black/45" />
          <AlertDialog.Content
            data-df-motion="sheet"
            className="fixed left-1/2 top-1/2 z-[71] w-[26rem] max-w-[90vw] -translate-x-1/2 -translate-y-1/2 border border-rule bg-tray p-5 shadow-(--elev-l) outline-none"
          >
            <AlertDialog.Title className="font-display text-lg text-ink">
              &ldquo;{pdfPending?.name}&rdquo;
            </AlertDialog.Title>
            <AlertDialog.Description className="mt-2 text-[13px] leading-5 text-ink-2">
              Edit the PDF itself on the proofing bench, or convert its text into an editable
              manuscript?
            </AlertDialog.Description>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <button type="button" className="btn-ghost">
                  Cancel
                </button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => {
                    const f = pdfPending;
                    setPdfPending(null);
                    if (f) void convertFile(f);
                  }}
                >
                  Convert to manuscript
                </button>
              </AlertDialog.Action>
              <AlertDialog.Action asChild>
                <button
                  type="button"
                  className="border border-rule bg-press px-3 py-1.5 font-mono text-[12px] uppercase tracking-widest text-press-ink hover:bg-press-hover"
                  onClick={() => {
                    const f = pdfPending;
                    setPdfPending(null);
                    if (f) {
                      stashBenchFile(f);
                      router.push("/pdf");
                    }
                  }}
                >
                  Edit in place
                </button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
      <ToastRack />
      <DropZone onFiles={(files) => void importMany([...files])} />
      <input
        ref={fileInput}
        type="file"
        accept=".md,.markdown,.txt,.json,.docx,.pdf,.csv,.tsv,.xlsx,.pptx,.epub,.ipynb,.html,.htm,.bib,.ris,image/*"
        className="hidden"
        multiple
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) void importMany(files);
        }}
      />
    </div>
  );
}

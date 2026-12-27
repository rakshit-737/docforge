"use client";
/* Local-first persistence — IndexedDB via idb (ledger D3: documents leave
   localStorage). One store, keyed per document: the workspace (lib/workspace.ts)
   decides WHICH key is live, and every reader who arrived before it existed
   keeps writing to the "current" slot they already had (§8.1).

   Ctrl+S = persist locally (ledger I2) — the shell binds it to flushNow and
   stamps the save state; explicit export actions produce files. */
import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { flushActiveLiveEdit } from "./live-edit";
import type { Settings } from "./settings";
import { useDocStore } from "./store";

export interface StoredDoc {
  id: string;
  title: string;
  source: string;
  settings: Settings;
  attachments: Record<string, unknown>;
  updatedAt: number;
}

export interface StoredDocMeta {
  id: string;
  title: string;
  updatedAt: number;
  words: number;
}

/* One snapshot on the version timeline (lib/versions.ts owns the policy; the
   shape lives here because the database schema has to be declared in ONE
   place — two openDB calls at different versions deadlock, the second waiting
   forever for the first connection to close). */
export interface StoredVersion {
  id: string;
  at: number;
  kind: "auto" | "manual";
  label?: string;
  docId: string;
  source: string;
  settings: Settings;
  words: number;
}

/* A typeface the reader supplied (lib/user-fonts.ts owns the reading and the
   registration). Keyed by family name, so a second file of the same family
   adds its cut instead of making a rival entry. Device-scoped on purpose:
   these bytes have no business inside every autosave. */
export interface StoredUserFont {
  name: string;
  stem: string;
  kind: "sans" | "serif";
  cuts: Partial<Record<"regular" | "bold" | "italic" | "boldItalic", string>>;
  addedAt: number;
}

/* A saved house style (lib/theme-presets.ts owns what counts as a "look"):
   the document's appearance with none of its content, keyed by its name. */
export interface StoredPreset {
  name: string;
  look: Record<string, unknown>;
  savedAt: number;
}

interface DocForgeDB extends DBSchema {
  documents: { key: string; value: StoredDoc };
  docMeta: { key: string; value: StoredDocMeta };
  versions: {
    key: string;
    value: StoredVersion;
    indexes: { "by-time": number; "by-doc": string };
  };
  fonts: { key: string; value: StoredUserFont };
  presets: { key: string; value: StoredPreset };
}

let db: Promise<IDBPDatabase<DocForgeDB>> | null = null;
/** The one connection to the "docforge" database, shared by every module that
    stores anything. Schema 2 added the version timeline, 3 the reader's own
    typefaces, 4 the saved house styles, 5 the lightweight docMeta index; each
    upgrade only creates what is missing, so a reader arriving from any
    earlier version keeps everything they had. */
export function docforgeDB(): Promise<IDBPDatabase<DocForgeDB>> {
  db ??= openDB<DocForgeDB>("docforge", 6, {
    upgrade(d, _oldVersion, _newVersion, tx) {
      if (!d.objectStoreNames.contains("documents")) {
        d.createObjectStore("documents", { keyPath: "id" });
      }
      if (!d.objectStoreNames.contains("docMeta")) {
        d.createObjectStore("docMeta", { keyPath: "id" });
      }
      if (!d.objectStoreNames.contains("versions")) {
        const vs = d.createObjectStore("versions", { keyPath: "id" });
        vs.createIndex("by-time", "at");
        vs.createIndex("by-doc", "docId");
      } else {
        const vs = tx.objectStore("versions");
        if (!vs.indexNames.contains("by-doc")) {
          vs.createIndex("by-doc", "docId");
        }
      }
      if (!d.objectStoreNames.contains("fonts")) {
        d.createObjectStore("fonts", { keyPath: "name" });
      }
      if (!d.objectStoreNames.contains("presets")) {
        d.createObjectStore("presets", { keyPath: "name" });
      }
    },
  }).catch((err) => {
    db = null;
    throw err;
  });
  return db;
}
const open = docforgeDB;

/** What to call a document in the rack. The document's own title field comes
    first (it is what the cover and the masthead print), then its opening
    heading — a rack where everything reads "Untitled document" would be no
    rack at all, and the first heading is what a writer actually recognises. */
export function docLabel(d: { title?: string; source?: string; settings?: Settings }): string {
  /* `d.title` carries the stored placeholder for an untitled document, which
     would otherwise beat the heading the writer can actually recognise. */
  const stored = d.title && d.title !== "Untitled document" ? d.title : "";
  const titled = (d.settings?.title as string) || stored;
  if (titled.trim()) return titled.trim();
  const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(d.source ?? "")?.[1];
  if (heading?.trim()) return heading.trim().slice(0, 80);
  const firstLine = (d.source ?? "").split("\n").find((l) => l.trim());
  return firstLine ? firstLine.trim().slice(0, 60) : "Untitled document";
}

export function summariseStoredDoc(d: StoredDoc): StoredDocMeta {
  return {
    id: d.id,
    title: docLabel(d),
    updatedAt: d.updatedAt ?? 0,
    words: (d.source?.trim().match(/\S+/g) ?? []).length,
  };
}

/** The slot every reader had before the workspace existed — still the
    default, so nobody's document moves on upgrade. */
export const CURRENT = "current";
let timer: ReturnType<typeof setTimeout> | null = null;
let lastSavedAt = 0;

let writeQueue: Promise<unknown> = Promise.resolve();
/** Serialize IndexedDB document writes + switches so a slow save on doc A can
    never interleave and clobber doc B. */
export function runSerializedWrite<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => undefined);
  return next;
}

export function cancelPendingAutosave(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/* Which document is live. lib/workspace.ts owns the switching; persistence
   only needs to know where to write, and a stale id here would autosave one
   document over another, so it is set in exactly one place. */
let activeId = CURRENT;
export const activeDocId = (): string => activeId;
export function setActiveDocId(id: string): void {
  activeId = id || CURRENT;
}

export async function writeDocRecord(doc: StoredDoc): Promise<void> {
  const d = await open();
  const tx = d.transaction(["documents", "docMeta"], "readwrite");
  await Promise.all([
    tx.objectStore("documents").put(doc),
    tx.objectStore("docMeta").put(summariseStoredDoc(doc)),
    tx.done,
  ]);
}

async function persistNowUnlocked(): Promise<number> {
  flushActiveLiveEdit(); // any pending manuscript edit reaches the source first
  const { source, settings, attachments } = useDocStore.getState();
  const doc: StoredDoc = {
    id: activeId,
    title: (settings.title as string) || "Untitled document",
    source,
    settings,
    attachments,
    updatedAt: Date.now(),
  };
  await writeDocRecord(doc);
  lastSavedAt = doc.updatedAt;
  return doc.updatedAt;
}

export function persistNow(): Promise<number> {
  cancelPendingAutosave();
  return runSerializedWrite(persistNowUnlocked);
}

export function savedAt(): number {
  return lastSavedAt;
}

/** Restore the live document; true when a stored slot exists (including an
    explicitly blank document — only a brand-new empty DB returns false). */
export async function restoreSession(): Promise<boolean> {
  try {
    const doc = await (await open()).get("documents", activeId);
    if (!doc) return false;
    useDocStore.getState().replaceDocument({
      source: doc.source,
      settings: doc.settings,
      attachments: doc.attachments,
    });
    lastSavedAt = doc.updatedAt;
    return true;
  } catch {
    return false;
  }
}

/** Debounced autosave, armed once by the shell. Returns the unsubscribe. */
export function armAutosave(onSaved?: (at: number) => void): () => void {
  const unsub = useDocStore.subscribe((s, prev) => {
    if (s.lastChangeOrigin === "boot") {
      cancelPendingAutosave();
      return;
    }
    if (
      s.source === prev.source &&
      s.settings === prev.settings &&
      s.attachments === prev.attachments
    ) {
      return;
    }
    cancelPendingAutosave();
    timer = setTimeout(async () => {
      timer = null;
      try {
        const at = await runSerializedWrite(persistNowUnlocked);
        onSaved?.(at);
      } catch {
        /* quota/private-mode — the wire ticker shows unsaved state instead */
      }
    }, 900);
  });
  return () => {
    unsub();
    cancelPendingAutosave();
  };
}

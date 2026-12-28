"use client";
/* Client wrapper for the opt-in Kokoro-82M neural TTS Web Worker
   (/kokoro/kokoro-worker.js) plus a lightweight Web Audio PCM player.
   Zero bytes download until the user explicitly clicks "Use AI Voice". */
import type { KokoroVoiceId } from "./pace-voices";

export type KokoroStatus = "idle" | "loading" | "ready" | "error";

export interface KokoroLoadProgress {
  fraction: number;
  message: string;
}

type PendingAudio = {
  resolve: (out: { pcm: Float32Array; sampleRate: number }) => void;
  reject: (err: Error) => void;
};

let worker: Worker | null = null;
let status: KokoroStatus = "idle";
let loadPromise: Promise<void> | null = null;
let reqSeq = 1;
const pending = new Map<number, PendingAudio>();
const listeners = new Set<(s: KokoroStatus, p: KokoroLoadProgress) => void>();

function emit(next: KokoroStatus, p: KokoroLoadProgress) {
  status = next;
  for (const fn of listeners) fn(next, p);
}

export function subscribeKokoro(fn: (s: KokoroStatus, p: KokoroLoadProgress) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getKokoroStatus(): KokoroStatus {
  return status;
}

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker("/kokoro/kokoro-worker.js", { type: "module" });
  worker.addEventListener("message", (event) => {
    const msg = event.data ?? {};
    if (msg.type === "progress") {
      const mb = msg.loaded ? ` (${(msg.loaded / 1048576).toFixed(0)} MB)` : "";
      const totalMb = msg.total ? ` / ${(msg.total / 1048576).toFixed(0)} MB` : "";
      const fraction = typeof msg.fraction === "number" ? msg.fraction : 0.05;
      emit("loading", {
        fraction,
        message:
          msg.status === "downloading"
            ? `Downloading neural voice model${mb}${totalMb}…`
            : msg.status === "done"
              ? "Preparing neural voice…"
              : "Starting neural voice engine…",
      });
      return;
    }
    if (msg.type === "ready") {
      emit("ready", { fraction: 1, message: "AI voice ready (cached offline)." });
      return;
    }
    if (msg.type === "audio") {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      p.resolve({
        pcm: new Float32Array(msg.pcm as ArrayBuffer),
        sampleRate: Number(msg.sampleRate) || 24000,
      });
      return;
    }
    if (msg.type === "error") {
      const err = new Error(String(msg.message || "Neural voice error"));
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)?.reject(err);
        pending.delete(msg.id);
      } else {
        emit("error", { fraction: 0, message: err.message });
      }
    }
  });
  worker.addEventListener("error", (e) => {
    const err = new Error(e.message || "Neural voice worker failed to start");
    emit("error", { fraction: 0, message: err.message });
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    loadPromise = null;
  });
  return worker;
}

export function loadKokoroVoice(): Promise<void> {
  if (status === "ready") return Promise.resolve();
  if (loadPromise) return loadPromise;

  const w = getWorker();
  emit("loading", { fraction: 0.02, message: "Starting neural voice engine…" });

  loadPromise = new Promise<void>((resolve, reject) => {
    const onMsg = (event: MessageEvent) => {
      const msg = event.data ?? {};
      if (msg.type === "ready") {
        cleanup();
        resolve();
      } else if (msg.type === "error" && !msg.id) {
        cleanup();
        loadPromise = null;
        reject(new Error(String(msg.message || "Could not load neural voice")));
      }
    };
    const onErr = (e: ErrorEvent) => {
      cleanup();
      loadPromise = null;
      reject(new Error(e.message || "Neural voice worker failed"));
    };
    const cleanup = () => {
      w.removeEventListener("message", onMsg);
      w.removeEventListener("error", onErr);
    };
    w.addEventListener("message", onMsg);
    w.addEventListener("error", onErr);
    w.postMessage({ type: "load" });
  });
  return loadPromise;
}

export async function synthesizeKokoro(
  text: string,
  voice: KokoroVoiceId,
  speed: number,
): Promise<{ pcm: Float32Array; sampleRate: number }> {
  await loadKokoroVoice();
  const w = getWorker();
  const id = reqSeq++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ type: "generate", id, text, voice, speed });
  });
}

/** Minimal Web Audio player for Kokoro PCM buffers with instant pause/resume/stop. */
export class KokoroAudioPlayer {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private paused = false;
  private playToken = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === "closed") {
      this.ctx = new AudioContext();
    }
    return this.ctx;
  }

  async play(
    pcm: Float32Array,
    sampleRate: number,
    onStart?: () => void,
    onEnd?: () => void,
  ): Promise<void> {
    this.stop();
    if (!pcm.length) {
      onEnd?.();
      return;
    }
    const token = ++this.playToken;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {}
    }
    if (token !== this.playToken) return;

    const buf = ctx.createBuffer(1, pcm.length, sampleRate);
    const channel = buf.getChannelData(0);
    channel.set(pcm);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    this.source = src;
    this.paused = false;

    src.onended = () => {
      if (this.source === src) this.source = null;
      if (token === this.playToken) onEnd?.();
    };
    onStart?.();
    src.start();
  }

  async pause(): Promise<void> {
    if (!this.ctx || !this.source || this.paused) return;
    this.paused = true;
    await this.ctx.suspend();
  }

  async resume(): Promise<void> {
    if (!this.ctx || !this.paused) return;
    this.paused = false;
    await this.ctx.resume();
  }

  isPaused(): boolean {
    return this.paused;
  }

  stop(): void {
    this.playToken++;
    this.paused = false;
    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
        this.source.disconnect();
      } catch {}
      this.source = null;
    }
    if (this.ctx && this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
  }

  dispose(): void {
    this.stop();
    if (this.ctx && this.ctx.state !== "closed") {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }
}

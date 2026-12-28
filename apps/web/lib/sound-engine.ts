"use client";
/* ============================================================
   sound-engine.ts — procedural Web Audio SFX & ambient desk music.

   100% same-origin synthesis (zero MP3 downloads, zero external URLs,
   strict CSP safe, works completely offline). Single module-level
   AudioContext survives client-side route transitions between /,
   /studio, /pdf, and /read so background music never cuts out.
   ============================================================ */
import { create } from "zustand";

export type KeyStyle = "mechanical" | "typewriter" | "soft";
export type SoundKind =
  | "key"
  | "space"
  | "enter"
  | "backspace"
  | "click"
  | "toggle"
  | "add"
  | "tab"
  | "success";

export interface SoundPrefs {
  sfxEnabled: boolean;
  musicEnabled: boolean;
  sfxVolume: number;
  musicVolume: number;
  keyStyle: KeyStyle;
}

const STORAGE_KEY = "docforge.sound.v1";

const DEFAULT_PREFS: SoundPrefs = {
  sfxEnabled: false,
  musicEnabled: false,
  sfxVolume: 0.45,
  musicVolume: 0.25,
  keyStyle: "mechanical",
};

function loadPrefs(): SoundPrefs {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const p = JSON.parse(raw) as Partial<SoundPrefs>;
    const keyStyle: KeyStyle =
      p.keyStyle === "typewriter" || p.keyStyle === "soft" || p.keyStyle === "mechanical"
        ? p.keyStyle
        : DEFAULT_PREFS.keyStyle;
    return {
      // Never auto-start music on load (browser autoplay policy).
      sfxEnabled: typeof p.sfxEnabled === "boolean" ? p.sfxEnabled : DEFAULT_PREFS.sfxEnabled,
      musicEnabled: false,
      sfxVolume:
        typeof p.sfxVolume === "number"
          ? Math.max(0, Math.min(1, p.sfxVolume))
          : DEFAULT_PREFS.sfxVolume,
      musicVolume:
        typeof p.musicVolume === "number"
          ? Math.max(0, Math.min(1, p.musicVolume))
          : DEFAULT_PREFS.musicVolume,
      keyStyle,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function savePrefs(p: SoundPrefs): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        sfxEnabled: p.sfxEnabled,
        sfxVolume: p.sfxVolume,
        musicVolume: p.musicVolume,
        keyStyle: p.keyStyle,
      }),
    );
  } catch {
    /* private mode */
  }
}

/* ---------------- Web Audio singleton ---------------- */

let audioCtx: AudioContext | null = null;
let noiseBuf: AudioBuffer | null = null;
let musicGain: GainNode | null = null;
let musicFilter: BiquadFilterNode | null = null;
let musicNodes: AudioNode[] = [];
let chordTimer: number | null = null;
let noteTimer: number | null = null;
let chordStep = 0;

// Warm late-night study chord progression (Dm9 -> G13 -> Cmaj9 -> A7alt-ish Am9)
const CHORDS: ReadonlyArray<ReadonlyArray<number>> = [
  [146.83, 220.0, 261.63, 329.63, 392.0], // Dm9
  [196.0, 246.94, 293.66, 329.63, 440.0], // G13-ish
  [130.81, 196.0, 246.94, 293.66, 329.63], // Cmaj9
  [110.0, 164.81, 196.0, 246.94, 261.63], // Am9
];

const BELL_NOTES = [523.25, 587.33, 659.25, 783.99, 880.0, 987.77];

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === ctx.sampleRate) return noiseBuf;
  const len = ctx.sampleRate * 2;
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    // Soft pinkish-ish desk noise
    data[i] = (Math.random() * 2 - 1) * 0.6;
  }
  noiseBuf = buf;
  return buf;
}

function playNoiseBurst(
  ctx: AudioContext,
  vol: number,
  freq: number,
  q: number,
  durSec: number,
  filterType: BiquadFilterType = "bandpass",
): void {
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const gain = ctx.createGain();
  const now = ctx.currentTime;
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(vol, now + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durSec);
  src.connect(filter).connect(gain).connect(ctx.destination);
  src.start(now, Math.random() * 1.2, durSec + 0.02);
}

function playTone(
  ctx: AudioContext,
  freq: number,
  endFreq: number,
  vol: number,
  durSec: number,
  wave: OscillatorType = "triangle",
): void {
  const osc = ctx.createOscillator();
  osc.type = wave;
  const now = ctx.currentTime;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq !== freq)
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + durSec);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(vol, now + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durSec);
  osc.connect(gain).connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durSec + 0.02);
}

export function playSound(kind: SoundKind): void {
  const { sfxEnabled, sfxVolume, keyStyle } = useSoundStore.getState();
  if (!sfxEnabled || sfxVolume <= 0.001) return;
  const ctx = getCtx();
  if (!ctx) return;

  const v = sfxVolume;
  const jitter = 0.92 + Math.random() * 0.16;

  switch (kind) {
    case "key": {
      if (keyStyle === "typewriter") {
        playNoiseBurst(ctx, v * 0.34, 2400 * jitter, 2.1, 0.032);
        playTone(ctx, 195 * jitter, 85, v * 0.16, 0.036, "triangle");
      } else if (keyStyle === "soft") {
        playTone(ctx, 320 * jitter, 140, v * 0.08, 0.03, "sine");
        playNoiseBurst(ctx, v * 0.07, 1600 * jitter, 1.4, 0.02);
      } else {
        // Tactile mechanical switch: crisp click + muted bottom-out thock
        playNoiseBurst(ctx, v * 0.24, 3100 * jitter, 2.8, 0.022);
        playTone(ctx, 160 * jitter, 72, v * 0.18, 0.04, "triangle");
      }
      break;
    }
    case "space": {
      const base = keyStyle === "typewriter" ? 130 : 108;
      playNoiseBurst(ctx, v * 0.26, 1150 * jitter, 1.5, 0.045);
      playTone(ctx, base * jitter, 58, v * 0.22, 0.055, "triangle");
      break;
    }
    case "backspace": {
      playNoiseBurst(ctx, v * 0.2, 1600 * jitter, 1.9, 0.032);
      playTone(ctx, 145 * jitter, 68, v * 0.15, 0.042, "sine");
      break;
    }
    case "enter": {
      if (keyStyle === "typewriter") {
        // Soft carriage return bell + thump
        playTone(ctx, 1280, 1265, v * 0.09, 0.24, "sine");
        playNoiseBurst(ctx, v * 0.26, 980, 1.2, 0.06);
      } else {
        playNoiseBurst(ctx, v * 0.22, 1400, 1.7, 0.04);
        playTone(ctx, 185, 92, v * 0.2, 0.065, "triangle");
      }
      break;
    }
    case "click": {
      playTone(ctx, 560 * jitter, 380, v * 0.08, 0.035, "sine");
      playNoiseBurst(ctx, v * 0.08, 2800, 3.0, 0.015);
      break;
    }
    case "tab": {
      playTone(ctx, 420 * jitter, 520, v * 0.075, 0.04, "sine");
      break;
    }
    case "toggle": {
      playTone(ctx, 340, 510, v * 0.09, 0.055, "triangle");
      break;
    }
    case "add": {
      // Friendly two-note chime when adding a text box, figure, block, or file
      playTone(ctx, 440, 440, v * 0.11, 0.14, "sine");
      window.setTimeout(() => {
        if (!useSoundStore.getState().sfxEnabled) return;
        const c2 = getCtx();
        if (c2) playTone(c2, 659.25, 659.25, v * 0.1, 0.22, "sine");
      }, 65);
      break;
    }
    case "success": {
      playTone(ctx, 523.25, 523.25, v * 0.1, 0.16, "sine");
      window.setTimeout(() => {
        if (!useSoundStore.getState().sfxEnabled) return;
        const c2 = getCtx();
        if (c2) playTone(c2, 783.99, 783.99, v * 0.09, 0.28, "sine");
      }, 90);
      break;
    }
  }
}

/* ---------------- Ambient generative music ---------------- */

function triggerChord(): void {
  const ctx = audioCtx;
  if (!ctx || !musicFilter || !musicGain) return;
  const chord = CHORDS[chordStep % CHORDS.length] ?? CHORDS[0];
  chordStep++;
  if (!chord) return;

  const now = ctx.currentTime;
  const dur = 6.8;
  for (const freq of chord) {
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, now);
    // Subtle analog detune warmth
    osc.detune.setValueAtTime((Math.random() - 0.5) * 6, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.055, now + 1.6);
    g.gain.setValueAtTime(0.048, now + dur - 2.2);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(g).connect(musicFilter);
    osc.start(now);
    osc.stop(now + dur + 0.1);
  }
}

function triggerSparseNote(): void {
  const ctx = audioCtx;
  if (!ctx || !musicFilter) return;
  const freq = BELL_NOTES[Math.floor(Math.random() * BELL_NOTES.length)] ?? 523.25;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, now);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(0.028, now + 0.03);
  g.gain.exponentialRampToValueAtTime(0.0001, now + 2.4);
  osc.connect(g).connect(musicFilter);
  osc.start(now);
  osc.stop(now + 2.5);
}

function startMusic(): void {
  const ctx = getCtx();
  if (!ctx || musicGain) return;
  const { musicVolume } = useSoundStore.getState();

  const master = ctx.createGain();
  master.gain.setValueAtTime(0.0001, ctx.currentTime);
  master.gain.exponentialRampToValueAtTime(
    Math.max(0.001, musicVolume * 0.9),
    ctx.currentTime + 1.1,
  );

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 920;
  filter.Q.value = 0.7;

  // Soft warm desk vinyl/rain bed
  const bed = ctx.createBufferSource();
  bed.buffer = getNoiseBuffer(ctx);
  bed.loop = true;
  const bedFilter = ctx.createBiquadFilter();
  bedFilter.type = "lowpass";
  bedFilter.frequency.value = 460;
  const bedGain = ctx.createGain();
  bedGain.gain.value = 0.018;
  bed.connect(bedFilter).connect(bedGain).connect(master);
  bed.start();

  filter.connect(master).connect(ctx.destination);
  musicGain = master;
  musicFilter = filter;
  musicNodes = [bed, bedFilter, bedGain, filter, master];

  chordStep = 0;
  triggerChord();
  chordTimer = window.setInterval(triggerChord, 5800);
  noteTimer = window.setInterval(() => {
    if (Math.random() > 0.35) triggerSparseNote();
  }, 3200);
}

function stopMusic(): void {
  if (chordTimer !== null) {
    clearInterval(chordTimer);
    chordTimer = null;
  }
  if (noteTimer !== null) {
    clearInterval(noteTimer);
    noteTimer = null;
  }
  const master = musicGain;
  const nodes = musicNodes;
  const ctx = audioCtx;
  musicGain = null;
  musicFilter = null;
  musicNodes = [];
  if (master && ctx) {
    const now = ctx.currentTime;
    try {
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), now);
      master.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
    } catch {}
    window.setTimeout(() => {
      for (const n of nodes) {
        try {
          if ("stop" in n && typeof (n as OscillatorNode).stop === "function") {
            (n as OscillatorNode).stop();
          }
          n.disconnect();
        } catch {}
      }
    }, 520);
  }
}

function updateMusicVolume(vol: number): void {
  if (!musicGain || !audioCtx) return;
  const now = audioCtx.currentTime;
  musicGain.gain.cancelScheduledValues(now);
  musicGain.gain.setTargetAtTime(Math.max(0.0001, vol * 0.9), now, 0.08);
}

/* ---------------- Store ---------------- */

export interface SoundState extends SoundPrefs {
  hydrated: boolean;
  hydrate(): void;
  setSfxEnabled(on: boolean): void;
  setMusicEnabled(on: boolean): void;
  setSfxVolume(v: number): void;
  setMusicVolume(v: number): void;
  setKeyStyle(style: KeyStyle): void;
}

export const useSoundStore = create<SoundState>((set, get) => ({
  ...DEFAULT_PREFS,
  hydrated: false,
  hydrate() {
    if (get().hydrated) return;
    set({ ...loadPrefs(), hydrated: true });
  },
  setSfxEnabled(on) {
    set({ sfxEnabled: on });
    savePrefs(get());
    if (on) playSound("toggle");
  },
  setMusicEnabled(on) {
    set({ musicEnabled: on });
    if (on) startMusic();
    else stopMusic();
  },
  setSfxVolume(v) {
    const clamped = Math.max(0, Math.min(1, v));
    set({ sfxVolume: clamped });
    savePrefs(get());
  },
  setMusicVolume(v) {
    const clamped = Math.max(0, Math.min(1, v));
    set({ musicVolume: clamped });
    updateMusicVolume(clamped);
    savePrefs(get());
  },
  setKeyStyle(keyStyle) {
    set({ keyStyle });
    savePrefs(get());
    if (get().sfxEnabled) playSound("key");
  },
}));

/** Map a KeyboardEvent key to the right tactile sound. */
export function soundForKey(key: string): SoundKind | null {
  if (key === " ") return "space";
  if (key === "Enter") return "enter";
  if (key === "Backspace" || key === "Delete") return "backspace";
  if (key === "Tab") return "tab";
  if (key.length === 1) return "key";
  return null;
}

let globalListenersAttached = false;

/** Attach one lightweight global listener for tactile keystrokes and button
    clicks across the whole app (no-op when SFX is turned off). */
export function attachGlobalSoundListeners(): () => void {
  if (typeof window === "undefined" || globalListenersAttached) return () => {};
  globalListenersAttached = true;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const { sfxEnabled } = useSoundStore.getState();
    if (!sfxEnabled) return;
    const kind = soundForKey(e.key);
    if (kind) playSound(kind);
  };

  const onPointerDown = (e: PointerEvent) => {
    const { sfxEnabled } = useSoundStore.getState();
    if (!sfxEnabled) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const btn = target.closest<HTMLElement>(
      "button, a[href], [role='tab'], [role='menuitem'], summary, .pe-tool",
    );
    if (!btn || btn.dataset.dfSilentSound !== undefined) return;
    // Let dedicated "add" controls chime via their own handler or attribute.
    const hint = btn.dataset.dfSound as SoundKind | undefined;
    if (hint) playSound(hint);
    else if (
      btn.matches(".pe-tool") &&
      ["text", "image", "whiteout", "highlight"].includes(btn.dataset.tool ?? "")
    ) {
      playSound("add");
    } else {
      playSound("click");
    }
  };

  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  return () => {
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    globalListenersAttached = false;
  };
}

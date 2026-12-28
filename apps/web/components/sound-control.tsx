"use client";
/* Compact global sound console (SFX + ambient desk music + key profile).
   Mounts cleanly inside any masthead (/, /studio, /pdf, /read) and drives
   the singleton Web Audio engine in lib/sound-engine.ts. */
import { useEffect, useRef, useState } from "react";
import {
  attachGlobalSoundListeners,
  type KeyStyle,
  playSound,
  useSoundStore,
} from "@/lib/sound-engine";

const KEY_STYLES: ReadonlyArray<{ id: KeyStyle; label: string }> = [
  { id: "mechanical", label: "Mechanical" },
  { id: "typewriter", label: "Typewriter" },
  { id: "soft", label: "Soft tap" },
];

export function SoundBootstrap() {
  useEffect(() => {
    useSoundStore.getState().hydrate();
    return attachGlobalSoundListeners();
  }, []);
  return null;
}

export function SoundControl({ variant = "desk" }: { variant?: "desk" | "editorial" }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const sfxEnabled = useSoundStore((s) => s.sfxEnabled);
  const musicEnabled = useSoundStore((s) => s.musicEnabled);
  const sfxVolume = useSoundStore((s) => s.sfxVolume);
  const musicVolume = useSoundStore((s) => s.musicVolume);
  const keyStyle = useSoundStore((s) => s.keyStyle);
  const setSfxEnabled = useSoundStore((s) => s.setSfxEnabled);
  const setMusicEnabled = useSoundStore((s) => s.setMusicEnabled);
  const setSfxVolume = useSoundStore((s) => s.setSfxVolume);
  const setMusicVolume = useSoundStore((s) => s.setMusicVolume);
  const setKeyStyle = useSoundStore((s) => s.setKeyStyle);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onEsc);
    };
  }, [open]);

  const active = sfxEnabled || musicEnabled;
  const triggerCls =
    variant === "editorial"
      ? `inline-flex items-center gap-2 rounded-[2px] border px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.09em] transition-colors ${
          active
            ? "border-[#c8412c]/70 bg-[#c8412c]/15 text-[#edeae2]"
            : "border-[#edeae2]/20 bg-transparent text-[#a3a9b5] hover:border-[#edeae2]/45 hover:text-[#edeae2]"
        }`
      : `btn-quiet inline-flex items-center gap-1.5 ${active ? "text-press" : ""}`;

  const panelCls =
    variant === "editorial"
      ? "absolute right-0 top-[calc(100%+8px)] z-50 w-[268px] rounded-[2px] border border-[#edeae2]/18 bg-[#111419] p-4 text-[#edeae2] shadow-[0_24px_60px_rgba(0,0,0,0.72)]"
      : "absolute right-0 top-[calc(100%+6px)] z-50 w-[264px] border border-rule bg-surface p-4 text-ink shadow-[var(--elev-l)]";

  const mutedCls = variant === "editorial" ? "text-[#9ea5b3]" : "text-ink-3";
  const lineCls = variant === "editorial" ? "border-[#edeae2]/14" : "border-line";

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        data-df-silent-sound=""
        aria-expanded={open}
        aria-label="Audio & tactile sound settings"
        onClick={() => {
          setOpen((o) => !o);
          if (sfxEnabled) playSound("click");
        }}
        className={triggerCls}
      >
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M11 5L6 9H2v6h4l5 4V5z" />
          {active ? (
            <>
              <path d="M15.5 8.5a5 5 0 0 1 0 7" />
              <path d="M19 5a10 10 0 0 1 0 14" />
            </>
          ) : (
            <path d="M22 9l-6 6M16 9l6 6" />
          )}
        </svg>
        <span>
          {musicEnabled && sfxEnabled
            ? "Audio On"
            : musicEnabled
              ? "Music On"
              : sfxEnabled
                ? "SFX On"
                : "Sound"}
        </span>
      </button>

      {open ? (
        <div role="dialog" aria-label="Desk audio" className={panelCls}>
          <div className={`mb-3 flex items-center justify-between border-b pb-2 ${lineCls}`}>
            <span className="font-mono text-[10.5px] uppercase tracking-[0.14em]">Desk Audio</span>
            <span className={`font-mono text-[10px] ${mutedCls}`}>Local Web Audio</span>
          </div>

          <div className="flex flex-col gap-3 text-[12.5px]">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span>
                <span className="block font-medium">Interactive sounds</span>
                <span className={`block text-[11px] ${mutedCls}`}>
                  Keys, clicks, switches &amp; adds
                </span>
              </span>
              <input
                type="checkbox"
                checked={sfxEnabled}
                onChange={(e) => setSfxEnabled(e.target.checked)}
                data-df-silent-sound=""
                className="h-4 w-4 accent-[#c8412c]"
              />
            </label>

            <div className="flex gap-1">
              {KEY_STYLES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  data-df-silent-sound=""
                  onClick={() => setKeyStyle(s.id)}
                  className={`flex-1 rounded-[2px] border px-1.5 py-1 font-mono text-[10px] uppercase tracking-wide transition-colors ${
                    keyStyle === s.id
                      ? variant === "editorial"
                        ? "border-[#edeae2]/55 bg-[#edeae2]/12 text-[#edeae2]"
                        : "border-rule bg-tray text-ink"
                      : variant === "editorial"
                        ? "border-[#edeae2]/16 text-[#9ea5b3] hover:text-[#edeae2]"
                        : "border-line text-ink-3 hover:text-ink"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <label className="flex flex-col gap-1">
              <span className="flex justify-between font-mono text-[10.5px] uppercase tracking-wider">
                <span className={mutedCls}>SFX Volume</span>
                <span>{Math.round(sfxVolume * 100)}%</span>
              </span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={sfxVolume}
                onChange={(e) => setSfxVolume(Number(e.target.value))}
                className="accent-[#c8412c]"
              />
            </label>

            <div className={`border-t pt-3 ${lineCls}`}>
              <label className="flex cursor-pointer items-center justify-between gap-3">
                <span>
                  <span className="block font-medium">Ambient music</span>
                  <span className={`block text-[11px] ${mutedCls}`}>
                    Warm generative study chords
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={musicEnabled}
                  onChange={(e) => setMusicEnabled(e.target.checked)}
                  data-df-silent-sound=""
                  className="h-4 w-4 accent-[#c8412c]"
                />
              </label>

              <label className="mt-2.5 flex flex-col gap-1">
                <span className="flex justify-between font-mono text-[10.5px] uppercase tracking-wider">
                  <span className={mutedCls}>Music Volume</span>
                  <span>{Math.round(musicVolume * 100)}%</span>
                </span>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={musicVolume}
                  onChange={(e) => setMusicVolume(Number(e.target.value))}
                  className="accent-[#c8412c]"
                />
              </label>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

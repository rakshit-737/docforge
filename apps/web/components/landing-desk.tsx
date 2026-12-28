"use client";
/* ============================================================
   landing-desk.tsx — Dark Swiss-Cyanotype interactive landing
   experience (fusion of Swiss Foundry grid + Cyanotype blueprint
   in dark mode). Zero external dependencies, live sandbox preview
   with optional Web Audio feedback, and inline PaceReader demo.
   ============================================================ */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { SoundControl } from "@/components/sound-control";
import { verbalize } from "@/lib/pace-symbols";
import { stashStudioFromReader } from "@/lib/read-handoff";
import { playSound, useSoundStore } from "@/lib/sound-engine";

type DemoId = "report" | "algo" | "math";

const DEMOS: ReadonlyArray<{
  id: DemoId;
  tab: string;
  title: string;
  source: string;
  voiceLine: string;
}> = [
  {
    id: "report",
    tab: "01 Report",
    title: "Distributed Storage Design",
    source: [
      "# Distributed Storage Design",
      "CSE3001 · Technical specification · Rev F",
      "",
      "## Architecture Summary",
      "Markdown composes live into tagged A4 pages with embedded OFL typefaces, citations, and native Word export.",
      "",
      "> Zero accounts. Zero servers. Files stay on this device.",
    ].join("\n"),
    voiceLine: "export(doc, format: PDF | DOCX) -> local_file",
  },
  {
    id: "algo",
    tab: "02 Algorithm",
    title: "Binary Search",
    source: [
      "# Binary Search Notes",
      "Copy directly from voice with PaceReader",
      "",
      "## Pseudocode",
      "while lo <= hi do",
      "    mid <- (lo + hi) / 2",
      "    if A[mid] == key then return mid",
    ].join("\n"),
    voiceLine: "    if A[mid] == key then return mid",
  },
  {
    id: "math",
    tab: "03 Equations",
    title: "Signal Processing Brief",
    source: [
      "# Fourier Transform Notes",
      "LaTeX preview + editable Word OMML equations",
      "",
      "## Core Identity",
      "$$F(w) = ∫ f(t) · e^(-iwt) dt$$",
      "Export preserves real math objects, running heads, and numbered figures.",
    ].join("\n"),
    voiceLine: "F(w) = ∑ x[k] · e^(-i·2πk/N)",
  },
];

function renderPreviewLines(raw: string) {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  return lines.map((line, i) => {
    const t = line.trim();
    const key = `${i}-${t.slice(0, 12)}`;
    if (!t) return null;
    if (t.startsWith("## ")) {
      return (
        <h4 key={key} className="lp-sheet-h2">
          {t.slice(3)}
        </h4>
      );
    }
    if (t.startsWith("# ")) {
      return (
        <div key={key} className="lp-sheet-band">
          <span className="lp-sheet-kicker">DOCFORGE PRESS · LIVE GALLEY</span>
          <h3>{t.slice(2)}</h3>
        </div>
      );
    }
    if (t.startsWith("> ")) {
      return (
        <blockquote key={key} className="lp-sheet-quote">
          {t.slice(2)}
        </blockquote>
      );
    }
    if (t.startsWith("$$") && t.endsWith("$$")) {
      return (
        <div key={key} className="lp-sheet-eq">
          {t.slice(2, -2)}
        </div>
      );
    }
    if (/^(while|for|if|else|return|\s{2,})/.test(line)) {
      return (
        <div key={key} className="lp-sheet-code">
          {line}
        </div>
      );
    }
    return (
      <p key={key} className="lp-sheet-p">
        {t}
      </p>
    );
  });
}

export function LandingDesk() {
  const router = useRouter();
  const [activeId, setActiveId] = useState<DemoId>("report");
  const [drafts, setDrafts] = useState<Record<DemoId, string>>(() => ({
    report: DEMOS[0]?.source ?? "",
    algo: DEMOS[1]?.source ?? "",
    math: DEMOS[2]?.source ?? "",
  }));
  const [speakSymbols, setSpeakSymbols] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const sfxEnabled = useSoundStore((s) => s.sfxEnabled);
  const setSfxEnabled = useSoundStore((s) => s.setSfxEnabled);
  const musicEnabled = useSoundStore((s) => s.musicEnabled);
  const setMusicEnabled = useSoundStore((s) => s.setMusicEnabled);

  const activeDemo = DEMOS.find((d) => d.id === activeId) ?? DEMOS[0];
  const currentSource = drafts[activeId];

  const spokenPreview = useMemo(
    () =>
      verbalize(activeDemo?.voiceLine ?? "", {
        speakSymbols,
        speakIndent: true,
        indentUnit: 4,
      }),
    [activeDemo?.voiceLine, speakSymbols],
  );

  const addCalloutBlock = () => {
    const addition = "\n\n> Added block — edit anything here or launch it in Studio.";
    setDrafts((prev) => ({
      ...prev,
      [activeId]: `${prev[activeId].trimEnd()}${addition}`,
    }));
    playSound("add");
  };

  const openDraftInStudio = () => {
    stashStudioFromReader(activeDemo?.title ?? "Draft", `${currentSource.trim()}\n`);
    playSound("success");
    router.push("/studio");
  };

  const speakSample = () => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    if (isSpeaking) {
      setIsSpeaking(false);
      return;
    }
    const u = new SpeechSynthesisUtterance(spokenPreview);
    u.rate = 0.85;
    u.onend = () => setIsSpeaking(false);
    u.onerror = () => setIsSpeaking(false);
    setIsSpeaking(true);
    window.speechSynthesis.speak(u);
  };

  return (
    <div className="lp-root">
      <div className="lp-frame">
        {/* Swiss-Cyanotype Grid Top Bar */}
        <header className="lp-topbar">
          <div className="lp-brand">
            <span className="lp-brand-mark" aria-hidden="true" />
            <span>DOCFORGE</span>
            <small>REV F</small>
          </div>
          <nav className="lp-nav" aria-label="Primary">
            <Link href="/studio">Studio</Link>
            <Link href="/pdf">PDF Bench</Link>
            <Link href="/read">PaceReader</Link>
            <a href="https://rakshit-737.github.io/docforge/classic/" rel="noopener noreferrer">
              Classic HTML
            </a>
          </nav>
          <div className="lp-top-actions">
            <SoundControl variant="blueprint" />
            <Link href="/studio" className="lp-cta-top" data-df-sound="success">
              Launch Studio ↗
            </Link>
          </div>
        </header>

        <main>
          {/* Poster Hero + Live Dual-Pane Interactive Workbench */}
          <section className="lp-hero">
            <div className="lp-hero-left">
              <div>
                <div className="lp-kicker">
                  <span>INDEX 01</span>
                  <span aria-hidden="true">/</span>
                  <span>SHEET 01 · LOCAL-FIRST DOCUMENT SUITE</span>
                </div>
                <h1 className="lp-h1">
                  Write.
                  <br />
                  Patch.
                  <br />
                  <span className="lp-accent">Listen.</span>
                </h1>
                <p className="lp-lead">
                  Markdown to publication-grade PDF &amp; Word. In-place PDF editing in original
                  fonts. Line-by-line speech and offline handwritten PDF OCR — all inside your
                  browser with zero servers.
                </p>

                <div className="lp-quick-ctas">
                  <Link href="/studio" className="lp-btn-stamp" data-df-sound="success">
                    Open the Studio ↗
                  </Link>
                  <Link href="/read" className="lp-btn-outline">
                    Read PDFs &amp; Notes Aloud
                  </Link>
                  <button
                    type="button"
                    data-df-silent-sound=""
                    className={`lp-btn-audio ${sfxEnabled || musicEnabled ? "is-on" : ""}`}
                    onClick={() => {
                      const turnOn = !sfxEnabled && !musicEnabled;
                      setSfxEnabled(turnOn);
                      setMusicEnabled(turnOn);
                    }}
                  >
                    <span className="lp-pulse" aria-hidden="true" />
                    {sfxEnabled || musicEnabled ? "Desk Audio Active" : "Enable Sounds & Music"}
                  </button>
                </div>
              </div>

              <div className="lp-routes">
                <Link href="/studio" className="lp-route">
                  <span className="lp-route-id">01 / STUDIO</span>
                  <b>Compose ↗</b>
                  <small>Live A4 sheets, math, citations &amp; native .docx</small>
                </Link>
                <Link href="/pdf" className="lp-route">
                  <span className="lp-route-id">02 / BENCH</span>
                  <b>Patch PDF ↗</b>
                  <small>Rewrite lines in embedded fonts, merge, split, rotate</small>
                </Link>
                <Link href="/read" className="lp-route">
                  <span className="lp-route-id">03 / READ</span>
                  <b>PaceReader + OCR ↗</b>
                  <small>Speak every symbol &amp; read handwritten scans offline</small>
                </Link>
              </div>
            </div>

            <div className="lp-hero-right">
              <div className="lp-dim-label" aria-hidden="true">
                <span>210 MM × 297 MM · INTERACTIVE SPECIMEN</span>
                <span>TRY TYPING BELOW</span>
              </div>

              {/* Dual-pane live sandbox */}
              <div className="lp-win">
                <div className="lp-win-bar">
                  <div className="lp-tabs" role="tablist" aria-label="Specimen templates">
                    {DEMOS.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        role="tab"
                        aria-selected={activeId === d.id}
                        data-df-sound="tab"
                        className={activeId === d.id ? "is-active" : ""}
                        onClick={() => setActiveId(d.id)}
                      >
                        {d.tab}
                      </button>
                    ))}
                  </div>
                  <div className="lp-win-tools">
                    <button
                      type="button"
                      data-df-sound="add"
                      onClick={addCalloutBlock}
                      title="Insert a callout box (plays a chime when SFX is enabled)"
                    >
                      + Box
                    </button>
                    <button
                      type="button"
                      data-df-sound="success"
                      className="lp-open-btn"
                      onClick={openDraftInStudio}
                    >
                      Edit in Studio ↗
                    </button>
                  </div>
                </div>

                <div className="lp-dual">
                  <label className="lp-dual-src">
                    <span className="sr-only">Live Markdown sandbox source</span>
                    <textarea
                      value={currentSource}
                      onChange={(e) =>
                        setDrafts((prev) => ({ ...prev, [activeId]: e.target.value }))
                      }
                      spellCheck={false}
                    />
                  </label>
                  <div className="lp-dual-sheet" aria-live="polite">
                    <div className="lp-sheet-rh">
                      <span>{activeDemo?.title}</span>
                      <span>A4 · MODERN</span>
                    </div>
                    {renderPreviewLines(currentSource)}
                    <div className="lp-sheet-foot">
                      <span>Embedded OFL Fonts</span>
                      <span>Page 1</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Inline PaceReader live voice bar */}
              <div className="lp-voice-bar">
                <div className="lp-voice-text">
                  <div className="lp-voice-head">
                    <span className="lp-voice-k">PACEREADER · LIVE VOICE</span>
                    <label className="lp-sym-toggle">
                      <input
                        type="checkbox"
                        checked={speakSymbols}
                        onChange={(e) => {
                          setSpeakSymbols(e.target.checked);
                          playSound("toggle");
                        }}
                      />
                      Symbols
                    </label>
                  </div>
                  <code>{activeDemo?.voiceLine.trim()}</code>
                  <small>
                    <b>SPEAKS:</b> {spokenPreview}
                  </small>
                </div>
                <div className="lp-voice-actions">
                  <button
                    type="button"
                    data-df-sound="click"
                    onClick={speakSample}
                    className={`lp-speak-btn ${isSpeaking ? "is-speaking" : ""}`}
                  >
                    {isSpeaking ? "Stop" : "Speak line"}
                  </button>
                  <Link href="/read" className="lp-voice-link">
                    OCR /read ↗
                  </Link>
                </div>
              </div>
            </div>
          </section>

          {/* Swiss Technical Specification Matrix */}
          <section className="lp-matrix" aria-label="Technical specifications">
            <div className="lp-cell">
              <div className="lp-big">
                0<span>KB</span>
              </div>
              <p>
                Uploaded to any server. Strict same-origin CSP enforces local-first privacy across
                every route.
              </p>
            </div>
            <div className="lp-cell">
              <div className="lp-big">
                10<span>+</span>
              </div>
              <p>
                Import formats: .docx, .pdf, .xlsx, .pptx, .epub, .ipynb, .md, .html, .csv, and
                images.
              </p>
            </div>
            <div className="lp-cell">
              <div className="lp-big">
                7<span>OFL</span>
              </div>
              <p>
                Embedded typefaces carried straight inside exported Word (.docx) files and print
                PDFs.
              </p>
            </div>
            <div className="lp-cell">
              <div className="lp-big">
                OCR<span>✓</span>
              </div>
              <p>
                On-device Tesseract LSTM WebAssembly reads scanned and handwritten notes aloud,
                offline.
              </p>
            </div>
          </section>

          {/* Blueprint Drafting Modules */}
          <section className="lp-modules" aria-label="Modules">
            <article className="lp-mod">
              <span className="lp-mod-tag">SHEET 01 · /STUDIO</span>
              <h2>Compose &amp; Typeset</h2>
              <p>
                Write Markdown with numbered headings, tables of contents, citations, footnotes,
                cross-references, callouts, and LaTeX math. Click directly into the composed page to
                edit with shared undo history.
              </p>
              <Link href="/studio" className="lp-mod-link">
                Open /studio →
              </Link>
            </article>
            <article className="lp-mod">
              <span className="lp-mod-tag">SHEET 02 · /PDF</span>
              <h2>Patch Finished PDFs</h2>
              <p>
                Double-click any printed line to rewrite it in the PDF&apos;s own embedded font. Add
                text, whiteout, highlights, or images — plus rotate, reorder, merge, split, and
                stamp page numbers on bytes.
              </p>
              <Link href="/pdf" className="lp-mod-link">
                Open /pdf →
              </Link>
            </article>
            <article className="lp-mod">
              <span className="lp-mod-tag">SHEET 03 · /READ</span>
              <h2>PaceReader &amp; Voice OCR</h2>
              <p>
                Hear your current Studio draft, any PDF, or photos of handwritten notes read aloud
                one line at a time — symbols, brackets, arrows, and indentation included — or
                continuously at prose speed.
              </p>
              <Link href="/read" className="lp-mod-link">
                Open /read →
              </Link>
            </article>
          </section>
        </main>

        {/* Architectural Title Block Footer */}
        <footer className="lp-footer">
          <div>
            <span>TITLE</span>
            <b>DocForge — Local-First Document Press</b>
          </div>
          <div>
            <span>AUDIO</span>
            <b>Procedural Web Audio SFX &amp; Study Ambience</b>
          </div>
          <div>
            <span>LICENSE</span>
            <b>MIT · Classic Single-File Edition Available</b>
          </div>
          <div>
            <span>CHECKED BY</span>
            <b>Nobody — 100% On-Device</b>
          </div>
        </footer>
      </div>
    </div>
  );
}

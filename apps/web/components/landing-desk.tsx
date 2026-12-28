"use client";
/* ============================================================
   landing-desk.tsx — Quiet dark editorial landing page.
   Restrained bookcloth slate ground, generous negative space,
   one real A4 specimen sheet, calm hairline index rows, and a
   subtle live writing/voice desk below the fold.
   ============================================================ */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { SoundControl } from "@/components/sound-control";
import { verbalize } from "@/lib/pace-symbols";
import { stashStudioFromReader } from "@/lib/read-handoff";
import { playSound } from "@/lib/sound-engine";

type SampleId = "essay" | "algo" | "notes";

const SAMPLES: ReadonlyArray<{
  id: SampleId;
  label: string;
  title: string;
  meta: string;
  source: string;
  voiceLine: string;
}> = [
  {
    id: "essay",
    label: "Report",
    title: "On Durable Architecture",
    meta: "Technical note · Source Serif · A4",
    source: [
      "# On Durable Architecture",
      "",
      "Software that handles your writing ought to behave like paper: fast to open, quiet while you think, and still readable twenty years from now.",
      "",
      "## Local by default",
      "Every page is composed right inside the browser. Export a tagged PDF for print, or a native Word document with embedded typefaces and real equations.",
      "",
      "> Nothing is uploaded. No account is required.",
    ].join("\n"),
    voiceLine: "export(document, format = PDF) -> local_file",
  },
  {
    id: "algo",
    label: "Algorithm",
    title: "Binary Search",
    meta: "Study sheet · PaceReader mode",
    source: [
      "# Binary Search",
      "",
      "While copying pseudocode into a notebook, PaceReader reads one line at a time — brackets, arrows, and indentation included.",
      "",
      "while lo <= hi do",
      "    mid <- (lo + hi) / 2",
      "    if A[mid] == key then return mid",
      "    else lo <- mid + 1",
    ].join("\n"),
    voiceLine: "    if A[mid] == key then return mid",
  },
  {
    id: "notes",
    label: "Handwritten Notes",
    title: "Lecture 04 — Signals",
    meta: "Offline OCR · WebAssembly",
    source: [
      "# Lecture 04 — Signals",
      "",
      "Drop a scanned PDF or a photo of handwritten notes into PaceReader. On-device OCR extracts the lines so you can fix a word and listen back.",
      "",
      "## Core identity",
      "$$F(ω) = ∫ f(t) · e^(-iωt) dt$$",
      "All processing stays inside this tab, even offline.",
    ].join("\n"),
    voiceLine: "F(ω) = ∑ x[k] · e^(-i·2πk/N)",
  },
];

function renderManuscript(raw: string) {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const nodes: React.ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const t = line.trim();
    const key = `${i}-${t.slice(0, 14)}`;
    if (!t) continue;
    if (t.startsWith("# ")) {
      nodes.push(
        <h3 key={key} className="ed-paper-h1">
          {t.slice(2)}
        </h3>,
      );
    } else if (t.startsWith("## ")) {
      nodes.push(
        <h4 key={key} className="ed-paper-h2">
          {t.slice(3)}
        </h4>,
      );
    } else if (t.startsWith("> ")) {
      nodes.push(
        <blockquote key={key} className="ed-paper-quote">
          {t.slice(2)}
        </blockquote>,
      );
    } else if (t.startsWith("$$") && t.endsWith("$$")) {
      nodes.push(
        <div key={key} className="ed-paper-eq">
          {t.slice(2, -2)}
        </div>,
      );
    } else if (/^(while|for|if|else|return|\s{2,})/.test(line)) {
      nodes.push(
        <div key={key} className="ed-paper-code">
          {line}
        </div>,
      );
    } else {
      nodes.push(
        <p key={key} className="ed-paper-p">
          {t}
        </p>,
      );
    }
  }
  return nodes;
}

export function LandingDesk() {
  const router = useRouter();
  const [sampleId, setSampleId] = useState<SampleId>("essay");
  const [drafts, setDrafts] = useState<Record<SampleId, string>>(() => ({
    essay: SAMPLES[0]?.source ?? "",
    algo: SAMPLES[1]?.source ?? "",
    notes: SAMPLES[2]?.source ?? "",
  }));
  const [speakingTarget, setSpeakingTarget] = useState<"hero" | "sample" | null>(null);

  const sample = SAMPLES.find((s) => s.id === sampleId) ?? SAMPLES[0];
  const draft = drafts[sampleId];

  const heroSpoken = useMemo(
    () =>
      verbalize("if A[mid] == key", {
        speakSymbols: true,
        speakIndent: false,
      }),
    [],
  );

  const sampleSpoken = useMemo(
    () =>
      verbalize(sample?.voiceLine ?? "", {
        speakSymbols: true,
        speakIndent: true,
        indentUnit: 4,
      }),
    [sample?.voiceLine],
  );

  const speak = (target: "hero" | "sample", line: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    if (speakingTarget === target) {
      setSpeakingTarget(null);
      return;
    }
    const u = new SpeechSynthesisUtterance(line);
    u.rate = 0.82;
    u.onend = () => setSpeakingTarget(null);
    u.onerror = () => setSpeakingTarget(null);
    setSpeakingTarget(target);
    window.speechSynthesis.speak(u);
  };

  const openInStudio = () => {
    stashStudioFromReader(sample?.title ?? "Untitled", `${draft.trim()}\n`);
    playSound("success");
    router.push("/studio");
  };

  return (
    <div className="ed-root">
      {/* Quiet single-row header */}
      <header className="ed-header">
        <div className="ed-shell ed-header-inner">
          <Link href="/" className="ed-wordmark">
            <span className="ed-dot" aria-hidden="true" />
            DocForge
          </Link>

          <nav className="ed-nav" aria-label="Primary">
            <Link href="/studio">Studio</Link>
            <Link href="/pdf">PDF Bench</Link>
            <Link href="/read">PaceReader</Link>
          </nav>

          <div className="ed-header-right">
            <SoundControl variant="editorial" />
            <Link href="/studio" className="ed-nav-open">
              Open Studio
            </Link>
          </div>
        </div>
      </header>

      <main className="ed-shell">
        {/* Hero — radical breathing room, one real printed sheet */}
        <section className="ed-hero">
          <div className="ed-hero-copy">
            <h1 className="ed-h1">
              A quiet press
              <br />
              for <em>serious</em>
              <br />
              documents.
            </h1>
            <p className="ed-lead">
              Compose Markdown into real typeset PDFs and Word files, patch finished PDFs in their
              own font, and listen to printed or handwritten pages aloud — entirely inside your
              browser.
            </p>
            <div className="ed-actions">
              <Link href="/studio" className="ed-btn-primary" data-df-sound="success">
                Open Studio
              </Link>
              <Link href="/read" className="ed-link-quiet">
                Read a PDF aloud <span aria-hidden="true">→</span>
              </Link>
            </div>
            <p className="ed-meta">
              No accounts. No uploads. Works offline with optional desk sounds &amp; ambience.
            </p>
          </div>

          <div className="ed-specimen">
            <article className="ed-sheet" aria-label="Sample typeset page">
              <div className="ed-sheet-top">
                <span>Quarterly Systems Note</span>
                <span>A4 · 210 × 297 mm</span>
              </div>
              <div className="ed-sheet-kicker">DOCFORGE PRESS</div>
              <h2 className="ed-sheet-title">On Durable Documents</h2>
              <p className="ed-sheet-author">Prepared locally · Embedded Source Serif</p>
              <hr className="ed-sheet-rule" />
              <h3 className="ed-sheet-h">1. Why plain text endures</h3>
              <p className="ed-sheet-text">
                A manuscript written in plain text outlives the editor that created it. DocForge
                sets your words with running heads, proper margins, footnotes, and mathematics —
                keeping the source cleanly yours.
              </p>
              <div className="ed-sheet-table">
                <div className="ed-tr ed-th">
                  <span>Instrument</span>
                  <span>Output</span>
                </div>
                <div className="ed-tr">
                  <span>Studio</span>
                  <span>Tagged PDF · .docx</span>
                </div>
                <div className="ed-tr">
                  <span>PDF Bench</span>
                  <span>In-place font patch</span>
                </div>
                <div className="ed-tr">
                  <span>PaceReader</span>
                  <span>Voice · Handwritten OCR</span>
                </div>
              </div>
              <p className="ed-sheet-fn">
                <sup>1</sup> Typeset live on-device; nothing is transmitted to a remote server.
              </p>
              <div className="ed-sheet-folio">Page 1</div>
            </article>

            {/* Tactile ruled index slip tucked beneath the sheet */}
            <div className="ed-slip">
              <div className="ed-slip-body">
                <code>if A[mid] == key</code>
                <span>{heroSpoken}</span>
              </div>
              <button
                type="button"
                data-df-sound="click"
                onClick={() => speak("hero", heroSpoken)}
                aria-label={
                  speakingTarget === "hero"
                    ? "Stop reading sample line"
                    : "Hear sample line read aloud"
                }
                className="ed-slip-play"
              >
                {speakingTarget === "hero" ? "Stop" : "Listen"}
              </button>
            </div>
          </div>
        </section>

        {/* Quiet full-width live writing bench */}
        <section className="ed-bench" aria-label="Interactive writing preview">
          <div className="ed-bench-head">
            <div className="ed-tabs" role="tablist" aria-label="Sample documents">
              {SAMPLES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={sampleId === s.id}
                  data-df-sound="tab"
                  className={sampleId === s.id ? "is-active" : ""}
                  onClick={() => setSampleId(s.id)}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              data-df-sound="success"
              className="ed-link-quiet ed-bench-cta"
              onClick={openInStudio}
            >
              Continue in Studio <span aria-hidden="true">→</span>
            </button>
          </div>

          <div className="ed-bench-grid">
            <label className="ed-editor">
              <span className="ed-label">Markdown source — try editing</span>
              <textarea
                value={draft}
                onChange={(e) =>
                  setDrafts((prev) => ({
                    ...prev,
                    [sampleId]: e.target.value,
                  }))
                }
                spellCheck={false}
              />
            </label>

            <div className="ed-preview-paper" aria-live="polite">
              <div className="ed-preview-meta">
                <span>{sample?.title}</span>
                <span>{sample?.meta}</span>
              </div>
              {renderManuscript(draft)}
              <div className="ed-preview-voice">
                <span>
                  <small>PaceReader reads</small>
                  {sampleSpoken}
                </span>
                <button
                  type="button"
                  data-df-sound="click"
                  onClick={() => speak("sample", sampleSpoken)}
                >
                  {speakingTarget === "sample" ? "Stop" : "Play"}
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Editorial index rows — no card soup */}
        <section className="ed-index" aria-label="Tools">
          <Link href="/studio" className="ed-row">
            <span className="ed-row-num">01</span>
            <h2 className="ed-row-title">Studio</h2>
            <p className="ed-row-desc">
              Write Markdown with equations, citations, callouts, and figures. Export tagged PDFs or
              native Word documents with embedded fonts.
            </p>
            <span className="ed-row-go">Open →</span>
          </Link>

          <Link href="/pdf" className="ed-row">
            <span className="ed-row-num">02</span>
            <h2 className="ed-row-title">PDF Bench</h2>
            <p className="ed-row-desc">
              Patch existing PDFs directly in their original fonts. Rotate, reorder, merge, split,
              and stamp page numbers without leaving the browser.
            </p>
            <span className="ed-row-go">Open →</span>
          </Link>

          <Link href="/read" className="ed-row">
            <span className="ed-row-num">03</span>
            <h2 className="ed-row-title">PaceReader</h2>
            <p className="ed-row-desc">
              Hear your document, any PDF, or photos of handwritten notes read aloud line by line —
              symbols and indentation included — with offline OCR.
            </p>
            <span className="ed-row-go">Open →</span>
          </Link>
        </section>
      </main>

      <footer className="ed-footer">
        <div className="ed-shell ed-footer-inner">
          <p>
            DocForge — free, MIT-licensed, and local-first. Also available as a{" "}
            <a href="https://rakshit-737.github.io/docforge/classic/" rel="noopener noreferrer">
              single-file classic edition
            </a>
            .
          </p>
          <p className="ed-footer-note">Built for calm reading and writing.</p>
        </div>
      </footer>
    </div>
  );
}

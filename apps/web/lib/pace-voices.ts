/* ============================================================
   pace-voices.ts — Voice ranking, Kokoro-82M voice catalog,
   prose-vs-code detection, and natural prose speech cleanup.
   Pure logic (no DOM / audio APIs) so everything is unit-tested.
   ============================================================ */

export type KokoroVoiceId =
  | "af_heart"
  | "af_bella"
  | "af_nicole"
  | "af_nova"
  | "af_sky"
  | "am_michael"
  | "am_adam"
  | "bf_emma"
  | "bm_george";

export interface KokoroVoiceInfo {
  id: KokoroVoiceId;
  label: string;
  accent: "US" | "UK";
  gender: "Female" | "Male";
  note: string;
}

export const KOKORO_VOICES: ReadonlyArray<KokoroVoiceInfo> = [
  { id: "af_heart", label: "Heart", accent: "US", gender: "Female", note: "Warm & expressive" },
  { id: "af_bella", label: "Bella", accent: "US", gender: "Female", note: "Clear & natural" },
  { id: "af_nova", label: "Nova", accent: "US", gender: "Female", note: "Bright & crisp" },
  { id: "af_nicole", label: "Nicole", accent: "US", gender: "Female", note: "Soft & calm" },
  { id: "af_sky", label: "Sky", accent: "US", gender: "Female", note: "Neutral & steady" },
  { id: "am_michael", label: "Michael", accent: "US", gender: "Male", note: "Deep & steady" },
  { id: "am_adam", label: "Adam", accent: "US", gender: "Male", note: "Warm narrator" },
  { id: "bf_emma", label: "Emma", accent: "UK", gender: "Female", note: "British studio" },
  { id: "bm_george", label: "George", accent: "UK", gender: "Male", note: "British narrator" },
];

export interface VoiceLike {
  voiceURI: string;
  name: string;
  lang: string;
  localService?: boolean;
  default?: boolean;
}

const NOVELTY_RE =
  /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|espeak|festival|fred|good news|hysterical|jester|junior|kathy|mbrola|organ|princess|ralph|superstar|trinoids|whisper|wobble|zarvox)\b/i;

/** Rank a browser speechSynthesis voice higher when it sounds natural and
    heavily penalize robotic/novelty voices (eSpeak, Albert, Bad News, etc.). */
export function scoreSpeechVoice(v: VoiceLike): number {
  const name = v.name || "";
  const uri = v.voiceURI || "";
  const lang = (v.lang || "").toLowerCase();
  const hay = `${name} ${uri}`;

  let score = 0;
  if (lang.startsWith("en-us") || lang.startsWith("en-gb")) score += 30;
  else if (lang.startsWith("en")) score += 20;
  else score -= 40;

  if (NOVELTY_RE.test(hay)) score -= 120;

  if (/\b(online \(natural\)|natural|neural)\b/i.test(hay)) score += 100;
  if (/\bpremium\b/i.test(hay)) score += 85;
  if (/\benhanced\b/i.test(hay)) score += 75;
  if (/\bsiri\b/i.test(hay)) score += 70;
  if (/google uk english female/i.test(hay)) score += 68;
  if (/google uk english male/i.test(hay)) score += 65;
  if (/google us english/i.test(hay)) score += 64;
  if (/\bgoogle\b/i.test(hay) && lang.startsWith("en")) score += 45;
  if (
    /\b(aria|jenny|guy|sonia|ryan|libby|samantha|ava|allison|serena|daniel|karen|moira|tessa)\b/i.test(
      hay,
    )
  ) {
    score += 48;
  }
  if (v.default && lang.startsWith("en")) score += 4;
  return score;
}

export function rankSpeechVoices<T extends VoiceLike>(voices: ReadonlyArray<T>): T[] {
  return [...voices].sort((a, b) => {
    const diff = scoreSpeechVoice(b) - scoreSpeechVoice(a);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });
}

export function pickBestSpeechVoice<T extends VoiceLike>(voices: ReadonlyArray<T>): T | undefined {
  return rankSpeechVoices(voices)[0];
}

export function isLikelyRoboticVoice(v: VoiceLike | undefined): boolean {
  if (!v) return false;
  return scoreSpeechVoice(v) < 0;
}

/** Heuristic to tell pseudocode/code apart from normal prose so PaceReader
    never reads commas and periods aloud inside essays or PDFs. */
export function looksLikeCode(text: string): boolean {
  const sample = text.trim();
  if (!sample) return false;
  const lines = sample.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (!lines.length) return false;

  let codeSignals = 0;
  const patterns: ReadonlyArray<RegExp> = [
    /<-|=>|:=|==|!=|<=|>=|&&|\|\|/,
    /\b[A-Za-z_]\w*\[[^\]]+\]/,
    /\b(while|for|if|else|return|function|def|const|let|var)\b.*[({:=<>]/,
    /[{};]/,
    /^\s{2,}\S/m,
    /\b[a-z]+_[a-z]+\b/,
  ];
  for (const re of patterns) {
    if (re.test(sample)) codeSignals++;
  }
  return codeSignals >= 2;
}

/** Strip Markdown furniture & awkward inline formatting for natural prose
    read-aloud while leaving punctuation intact so TTS pauses naturally. */
export function cleanProseForSpeech(rawLine: string): string {
  let s = rawLine.trim();
  if (!s) return "";
  // Drop fenced-code markers and horizontal rules completely
  if (/^(```|~~~|---+$|\*\*\*+$)/.test(s)) return "";
  // Headings & blockquotes
  s = s.replace(/^#{1,6}\s+/, "");
  s = s.replace(/^>\s*/, "");
  // Bullet / task list markers
  s = s.replace(/^[-*+]\s+\[[ xX]\]\s+/, "");
  s = s.replace(/^[-*+]\s+/, "");
  // Links [label](url) -> label
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1");
  // Bold / italic / inline code / display math wrappers
  s = s.replace(/\$\$([^$]+)\$\$/g, "$1");
  s = s.replace(/\*\*([^*]+)\*\*/g, "$1");
  s = s.replace(/__([^_]+)__/g, "$1");
  s = s.replace(/\*([^*]+)\*/g, "$1");
  s = s.replace(/`([^`]+)`/g, "$1");
  // DocForge bracket directives like [pagebreak] or [toc]
  s = s.replace(/^\[(pagebreak|toc)\]$/i, "");
  // Table cell separators read better with slight pauses
  s = s.replace(/^\|(.+)\|$/, "$1").replace(/\s*\|\s*/g, ", ");
  // Soften arrows and bullets
  s = s.replace(/\s*(→|->)\s*/g, " to ");
  s = s.replace(/\s*←\s*/g, " from ");
  s = s.replace(/\s*[•·]\s*/g, ", ");
  // Collapse whitespace
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

/* ============================================================
   pace-symbols.ts — PaceReader symbol verbalizer (ported from
   https://github.com/rakshit-737/pace-reader js/symbols.js).

   Pure logic, no DOM: turns a raw line of text (pseudocode,
   algorithms, equations, prose, OCR output) into the exact words
   the Web Speech API should say, so every bracket, arrow, operator
   and indentation level is heard unambiguously.
   ============================================================ */

export interface VerbalizeOptions {
  speakSymbols?: boolean;
  speakIndent?: boolean;
  indentUnit?: number;
}

export interface SpellOptions {
  speakIndent?: boolean;
  indentUnit?: number;
}

/** Multi-character operators — longest match wins, so "<=" is never
    split into "less than, equals". */
export const MULTI_TOKENS: ReadonlyArray<readonly [string, string]> = [
  ["<<=", "shift left equals"],
  [">>=", "shift right equals"],
  ["===", "triple equals"],
  ["!==", "exclamation double equals"],
  ["...", "dot dot dot"],
  ["**=", "double star equals"],
  ["//=", "double slash equals"],
  ["<=", "less than or equal to"],
  [">=", "greater than or equal to"],
  ["==", "double equals"],
  ["!=", "not equals"],
  ["<-", "left arrow"],
  ["->", "arrow"],
  ["=>", "fat arrow"],
  ["++", "plus plus"],
  ["--", "minus minus"],
  ["+=", "plus equals"],
  ["-=", "minus equals"],
  ["*=", "star equals"],
  ["/=", "slash equals"],
  ["%=", "percent equals"],
  ["&&", "double ampersand"],
  ["||", "double pipe"],
  ["<<", "shift left"],
  [">>", "shift right"],
  ["::", "double colon"],
  [":=", "colon equals"],
  ["//", "double slash"],
  ["/*", "slash star"],
  ["*/", "star slash"],
  ["**", "double star"],
  ["..", "dot dot"],
];

export const SINGLE_TOKENS: Readonly<Record<string, string>> = {
  "(": "open paren",
  ")": "close paren",
  "[": "open bracket",
  "]": "close bracket",
  "{": "open brace",
  "}": "close brace",
  "<": "less than",
  ">": "greater than",
  "=": "equals",
  "+": "plus",
  "-": "minus",
  "*": "star",
  "/": "slash",
  "\\": "backslash",
  "%": "percent",
  _: "underscore",
  "^": "caret",
  "&": "ampersand",
  "|": "pipe",
  "!": "exclamation mark",
  "?": "question mark",
  "~": "tilde",
  "#": "hash",
  "@": "at sign",
  $: "dollar sign",
  ";": "semicolon",
  ":": "colon",
  ",": "comma",
  ".": "dot",
  '"': "quote",
  "'": "apostrophe",
  "`": "backtick",
  "←": "left arrow",
  "→": "arrow",
  "↑": "up arrow",
  "↓": "down arrow",
  "≤": "less than or equal to",
  "≥": "greater than or equal to",
  "≠": "not equal",
  "≈": "approximately equal",
  "±": "plus or minus",
  "×": "times",
  "÷": "divided by",
  "−": "minus",
  "√": "square root",
  "∞": "infinity",
  "∈": "element of",
  "∉": "not element of",
  "∅": "empty set",
  "∪": "union",
  "∩": "intersection",
  "⊂": "subset of",
  "⊆": "subset or equal",
  "∀": "for all",
  "∃": "there exists",
  "∑": "summation",
  "∏": "product",
  "∧": "logical and",
  "∨": "logical or",
  "¬": "not",
  "⌊": "floor open",
  "⌋": "floor close",
  "⌈": "ceiling open",
  "⌉": "ceiling close",
  π: "pi",
  θ: "theta",
  Θ: "big theta",
  Ω: "big omega",
  λ: "lambda",
  Δ: "delta",
  α: "alpha",
  β: "beta",
  ε: "epsilon",
  μ: "mu",
  σ: "sigma",
  "°": "degrees",
  "§": "section",
  "•": "bullet",
  "…": "dot dot dot",
};

const isWordChar = (c: string) => /[A-Za-z0-9]/.test(c);
const isDigit = (c: string) => /[0-9]/.test(c);

/** Smallest leading-space count (>1) across lines = one indent level.
    Falls back to 4 when the text gives no hint. */
export function detectIndentUnit(lineTexts: readonly string[]): number {
  let unit = 0;
  for (const line of lineTexts) {
    const m = /^( +)/.exec(line);
    if (m?.[1]) {
      const n = m[1].length;
      if (n > 1 && (unit === 0 || n < unit)) unit = n;
    }
  }
  return unit >= 2 ? unit : 4;
}

export function indentLevel(rawLine: string, indentUnit = 4): number {
  const unit = indentUnit || 4;
  const lead = /^[\t ]*/.exec(rawLine)?.[0] ?? "";
  let spaces = 0;
  let tabs = 0;
  for (let i = 0; i < lead.length; i++) {
    if (lead[i] === "\t") tabs++;
    else spaces++;
  }
  return tabs + Math.round(spaces / unit);
}

/** Turn a raw line into its exact spoken form. */
export function verbalize(rawLine: string, opts: VerbalizeOptions = {}): string {
  const speakSymbols = opts.speakSymbols !== false;
  const speakIndent = opts.speakIndent !== false;
  const indentUnit = opts.indentUnit || 4;

  let spoken = "";
  const push = (word: string) => {
    if (spoken && spoken[spoken.length - 1] !== " ") spoken += " ";
    spoken += `${word} `;
  };

  if (speakSymbols) {
    const text = rawLine;
    let i = 0;
    while (i < text.length) {
      const ch = text[i] ?? "";

      let matched: readonly [string, string] | null = null;
      for (const tok of MULTI_TOKENS) {
        if (text.startsWith(tok[0], i)) {
          matched = tok;
          break;
        }
      }
      if (matched) {
        push(matched[1]);
        i += matched[0].length;
        continue;
      }

      // apostrophe inside a word (don't, it's) — keep it natural
      const prev = i > 0 ? (text[i - 1] ?? "") : "";
      const next = i + 1 < text.length ? (text[i + 1] ?? "") : "";
      if (ch === "'" && prev && next && isWordChar(prev) && /[A-Za-z]/.test(next)) {
        spoken = `${spoken.replace(/ $/, "")}'`;
        i++;
        continue;
      }

      // decimal point between digits: 3.14 -> "3 point 14"
      if (ch === "." && prev && next && isDigit(prev) && isDigit(next)) {
        push("point");
        i++;
        continue;
      }

      const single = Object.hasOwn(SINGLE_TOKENS, ch) ? SINGLE_TOKENS[ch] : undefined;
      if (single) {
        push(single);
        i++;
        continue;
      }

      if (/\s/.test(ch)) {
        if (spoken && spoken[spoken.length - 1] !== " ") spoken += " ";
        i++;
        continue;
      }

      spoken += ch;
      i++;
    }
  } else {
    spoken = rawLine.trim();
  }

  spoken = spoken.replace(/\s+/g, " ").trim();

  if (speakIndent) {
    const lvl = indentLevel(rawLine, indentUnit);
    if (lvl > 0) spoken = `indent ${lvl}, ${spoken}`;
  }

  return spoken;
}

/** Spell a line character by character (exact transcription mode). */
export function spellOut(rawLine: string, opts: SpellOptions = {}): string {
  const speakIndent = opts.speakIndent !== false;
  const indentUnit = opts.indentUnit || 4;

  const text = rawLine.replace(/^[\t ]+/, "");
  const parts: string[] = [];
  for (let i = 0; i < text.length; i++) {
    let ch = text[i] ?? "";
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      ch = text.slice(i, i + 2);
      i++;
    }
    if (/[A-Z]/.test(ch)) parts.push(`capital ${ch.toLowerCase()}`);
    else if (/[a-z]/.test(ch)) parts.push(ch);
    else if (/[0-9]/.test(ch)) parts.push(ch);
    else if (ch === " ") parts.push("space");
    else if (ch === "\t") parts.push("tab");
    else if (Object.hasOwn(SINGLE_TOKENS, ch)) parts.push(SINGLE_TOKENS[ch] ?? ch);
    else parts.push(ch);
  }
  let spoken = parts.join(", ");
  if (speakIndent) {
    const lvl = indentLevel(rawLine, indentUnit);
    if (lvl > 0) spoken = `indent ${lvl}, ${spoken}`;
  }
  return spoken;
}

export interface SpeechLine {
  text: string;
  rawIndex: number;
}

export function parseSpeechLines(text: string): SpeechLine[] {
  const out: SpeechLine[] = [];
  const parts = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i] ?? "";
    if (line.trim()) out.push({ text: line, rawIndex: i });
  }
  return out;
}

export const PACE_EXAMPLE_TEXT = [
  "BinarySearch(A[1..n], key):",
  "    lo <- 1",
  "    hi <- n",
  "    while lo <= hi do",
  "        mid <- (lo + hi) / 2",
  "        if A[mid] == key then",
  "            return mid",
  "        else if A[mid] < key then",
  "            lo <- mid + 1",
  "        else",
  "            hi <- mid - 1",
  "    return -1",
].join("\n");

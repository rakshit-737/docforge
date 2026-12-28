import { describe, expect, it } from "vitest";
import {
  detectIndentUnit,
  indentLevel,
  parseSpeechLines,
  spellOut,
  verbalize,
} from "./pace-symbols";

const opts = { speakSymbols: true, speakIndent: true, indentUnit: 4 };

describe("pace-symbols verbalize", () => {
  it("handles brackets, ranges, and colon", () => {
    expect(verbalize("BinarySearch(A[1..n], key):", opts)).toBe(
      "BinarySearch open paren A open bracket 1 dot dot n close bracket comma key close paren colon",
    );
  });

  it("announces indentation and multi-character operators", () => {
    expect(verbalize("        if A[mid] == key then", opts)).toBe(
      "indent 2, if A open bracket mid close bracket double equals key then",
    );
    expect(verbalize("    lo <- 1", opts)).toBe("indent 1, lo left arrow 1");
    expect(verbalize("a <= b && c != d", opts)).toBe(
      "a less than or equal to b double ampersand c not equals d",
    );
    expect(verbalize("result -> next // comment", opts)).toBe(
      "result arrow next double slash comment",
    );
    expect(verbalize("dp[i][j] := max(dp[i-1][j], dp[i][j-1])", opts)).toBe(
      "dp open bracket i close bracket open bracket j close bracket colon equals max open paren dp open bracket i minus 1 close bracket open bracket j close bracket comma dp open bracket i close bracket open bracket j minus 1 close bracket close paren",
    );
  });

  it("keeps decimals as point and contractions natural", () => {
    expect(verbalize("x = 3.14 * r^2", opts)).toBe("x equals 3 point 14 star r caret 2");
    expect(verbalize("don't stop", opts)).toBe("don't stop");
  });

  it("handles loops, underscores, unicode math, tabs, and toggles", () => {
    expect(verbalize("for (i = 0; i < n; i++) {", opts)).toBe(
      "for open paren i equals 0 semicolon i less than n semicolon i plus plus close paren open brace",
    );
    expect(verbalize("max_sum += arr[i]", opts)).toBe(
      "max underscore sum plus equals arr open bracket i close bracket",
    );
    expect(verbalize("x ← ⌊n ÷ 2⌋", opts)).toBe(
      "x left arrow floor open n divided by 2 floor close",
    );
    expect(verbalize("a == b", { speakSymbols: false, speakIndent: false })).toBe("a == b");
    expect(verbalize("    x = 1", { speakSymbols: true, speakIndent: false, indentUnit: 4 })).toBe(
      "x equals 1",
    );
    expect(verbalize("\t\treturn x", opts)).toBe("indent 2, return x");
  });

  it("ignores Object.prototype keys in token lookup", () => {
    expect(verbalize("constructor toString", opts)).toBe("constructor toString");
  });
});

describe("pace-symbols spellOut", () => {
  it("spells capitals, symbols, spaces, indent, and surrogate pairs", () => {
    expect(spellOut("Ab(1", { speakIndent: false })).toBe("capital a, b, open paren, 1");
    expect(spellOut("    hi", { speakIndent: true, indentUnit: 4 })).toBe("indent 1, h, i");
    expect(spellOut("a b", { speakIndent: false })).toBe("a, space, b");
    expect(spellOut("a\u{1D465}\u{1F600}", { speakIndent: false })).toBe("a, \u{1D465}, \u{1F600}");
  });
});

describe("pace-symbols indent and line helpers", () => {
  it("detects indent unit and level", () => {
    expect(detectIndentUnit(["def f():", "  x = 1", "    y = 2"])).toBe(2);
    expect(detectIndentUnit(["a", "b"])).toBe(4);
    expect(indentLevel("      x", 4)).toBe(2);
    expect(indentLevel("x", 4)).toBe(0);
  });

  it("skips blank lines and normalises CRLF", () => {
    expect(parseSpeechLines("one\r\n\r\n  two  \n\nthree")).toEqual([
      { text: "one", rawIndex: 0 },
      { text: "  two  ", rawIndex: 2 },
      { text: "three", rawIndex: 4 },
    ]);
  });
});

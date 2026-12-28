import { describe, expect, it } from "vitest";
import { linesFromPdfItems, parsePageNumbers } from "./pdf-ocr";

describe("pdf-ocr parsePageNumbers", () => {
  it("returns all pages when spec is blank", () => {
    expect(parsePageNumbers("", 4)).toEqual([1, 2, 3, 4]);
    expect(parsePageNumbers(undefined, 3)).toEqual([1, 2, 3]);
  });

  it("parses ranges, open bounds, reversed ranges, and duplicates", () => {
    expect(parsePageNumbers("1-3, 2, 5-", 6)).toEqual([1, 2, 3, 5, 6]);
    expect(parsePageNumbers("4-2", 5)).toEqual([2, 3, 4]);
    expect(parsePageNumbers("-2", 5)).toEqual([1, 2]);
  });

  it("ignores invalid and out-of-range tokens", () => {
    expect(parsePageNumbers("abc, 99", 4)).toEqual([]);
  });
});

describe("pdf-ocr linesFromPdfItems", () => {
  it("orders runs top-to-bottom and preserves indentation", () => {
    const items = [
      { str: "if x == 1:", transform: [12, 0, 0, 12, 72, 700], width: 55 },
      { str: "return", transform: [12, 0, 0, 12, 108, 680], width: 32 },
      { str: "true", transform: [12, 0, 0, 12, 148, 680], width: 22 },
      { str: "Title", transform: [16, 0, 0, 16, 72, 740], width: 40 },
    ];
    expect(linesFromPdfItems(items)).toEqual(["Title", "if x == 1:", "    return true"]);
  });

  it("returns empty array when no non-empty text runs exist", () => {
    expect(linesFromPdfItems([{ str: "   ", transform: [12, 0, 0, 12, 0, 0], width: 0 }])).toEqual(
      [],
    );
  });
});

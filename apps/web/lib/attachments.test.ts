import { describe, expect, it } from "vitest";
import { pruneUnusedAttachments, rewriteShotSource } from "./attachments";

describe("rewriteShotSource", () => {
  it("attaches and replaces keys while preserving options and caption", () => {
    const src = [
      "# Figures",
      "",
      "[screenshot: Architecture | w:65% | #fig:arch | noborder]",
      "",
      "[screenshot: Second | img:old123 | w:80%]",
    ].join("\n");

    const attachFirst = rewriteShotSource(src, 0, "new111");
    expect(attachFirst.previousKey).toBeNull();
    expect(attachFirst.source).toContain(
      "[screenshot: Architecture | img:new111 | w:65% | #fig:arch | noborder]",
    );

    const replaceSecond = rewriteShotSource(attachFirst.source, 1, "new222");
    expect(replaceSecond.previousKey).toBe("old123");
    expect(replaceSecond.source).toContain("[screenshot: Second | img:new222 | w:80%]");

    const removed = rewriteShotSource(replaceSecond.source, 1, null);
    expect(removed.previousKey).toBe("new222");
    expect(removed.source).toContain("[screenshot: Second | w:80%]");
  });

  it("handles bare placeholders cleanly", () => {
    const res = rewriteShotSource("[screenshot]", 0, "k1");
    expect(res.source).toBe("[screenshot | img:k1]");
    const cleared = rewriteShotSource(res.source, 0, null);
    expect(cleared.source).toBe("[screenshot]");
  });
});

describe("pruneUnusedAttachments", () => {
  it("drops orphan blobs and returns the original reference when all are referenced", () => {
    const src = ["[screenshot: A | img:keep1]", "[screenshot: B | img:keep2 | w:50%]"].join("\n");
    const intact = { keep1: { dataUrl: "x" }, keep2: { dataUrl: "y" } };
    expect(pruneUnusedAttachments(src, intact)).toBe(intact);

    const withOrphan = { ...intact, stale: { dataUrl: "z" } };
    expect(pruneUnusedAttachments(src, withOrphan)).toEqual(intact);
  });
});

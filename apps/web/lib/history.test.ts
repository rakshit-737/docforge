import { beforeEach, describe, expect, it } from "vitest";
import { diffSplice, docHistory } from "./history";
import { setActiveDocId } from "./persistence";
import { defaultSettings } from "./settings";
import { consumeSplice, useDocStore } from "./store";

describe("diffSplice", () => {
  it("computes minimal prefix/suffix range for middle edits", () => {
    expect(diffSplice("Hello world!", "Hello DocForge world!")).toEqual({
      from: 6,
      to: 6,
      insert: "DocForge ",
    });
    expect(diffSplice("abc def ghi", "abc xyz ghi")).toEqual({
      from: 4,
      to: 7,
      insert: "xyz",
    });
    expect(diffSplice("same", "same")).toEqual({ from: 4, to: 4, insert: "" });
  });
});

describe("docHistory per-document isolation and boot reset", () => {
  beforeEach(() => {
    docHistory.clearAll();
    setActiveDocId("doc-a");
    useDocStore.setState({
      source: "",
      settings: defaultSettings(),
      attachments: {},
      accentTouched: false,
      docEpoch: 0,
      lastChangeOrigin: "boot",
      dirtySeq: 0,
    });
    consumeSplice();
  });

  it("never undoes a restored document back to the pre-boot empty placeholder", () => {
    const detach = docHistory.attach();
    useDocStore.getState().replaceDocument({
      source: "# Restored tour",
      settings: defaultSettings(),
    });
    docHistory.undo("doc-a");
    expect(useDocStore.getState().source).toBe("# Restored tour");
    detach();
  });

  it("keeps undo/redo stacks strictly scoped per document and emits minimal splices", () => {
    const detach = docHistory.attach();
    setActiveDocId("doc-a");
    useDocStore.getState().replaceDocument({
      source: "Doc A start",
      settings: defaultSettings(),
    });
    docHistory.reset("Doc A start", "doc-a");
    useDocStore.getState().setSource("Doc A edited");

    setActiveDocId("doc-b");
    useDocStore.getState().replaceDocument({
      source: "Doc B start",
      settings: defaultSettings(),
    });
    docHistory.reset("Doc B start", "doc-b");
    useDocStore.getState().setSource("Doc B step 2");

    // Undo in Doc B reverts only Doc B and records a minimal splice
    docHistory.undo("doc-b");
    expect(useDocStore.getState().source).toBe("Doc B start");
    expect(consumeSplice()).toEqual({ from: 8, to: 12, insert: "art" });

    // Switch back to Doc A — Doc A still has its own independent stack
    setActiveDocId("doc-a");
    useDocStore.getState().replaceDocument({
      source: "Doc A edited",
      settings: defaultSettings(),
    });
    docHistory.undo("doc-a");
    expect(useDocStore.getState().source).toBe("Doc A start");
    docHistory.redo("doc-a");
    expect(useDocStore.getState().source).toBe("Doc A edited");

    docHistory.clear("doc-b");
    detach();
  });
});

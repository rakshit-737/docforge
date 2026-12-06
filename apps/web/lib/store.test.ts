import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSettings } from "./settings";
import { useDocStore } from "./store";

describe("useDocStore state guarantees", () => {
  beforeEach(() => {
    useDocStore.setState({
      source: "initial",
      settings: defaultSettings(),
      attachments: {},
      accentTouched: false,
      docEpoch: 0,
      lastChangeOrigin: "boot",
      dirtySeq: 0,
    });
  });

  it("ignores redundant setSource and patchSettings calls without firing subscribers", () => {
    const spy = vi.fn();
    const unsub = useDocStore.subscribe(spy);

    useDocStore.getState().setSource("initial");
    useDocStore.getState().patchSettings({ theme: defaultSettings().theme });
    expect(spy).not.toHaveBeenCalled();

    useDocStore.getState().setSource("updated", "source");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(useDocStore.getState().lastChangeOrigin).toBe("source");
    unsub();
  });

  it("increments docEpoch only on replaceDocument and preserves auto-accent until manually touched", () => {
    const s0 = useDocStore.getState().docEpoch;
    useDocStore.getState().patchSettings({ theme: "executive" }, "settings-instant");
    expect(useDocStore.getState().settings.accent).toBe("#1f3a5f");
    expect(useDocStore.getState().docEpoch).toBe(s0);

    useDocStore.getState().patchSettings({ accent: "#123456" }, "settings-instant");
    useDocStore.getState().patchSettings({ theme: "academic" }, "settings-instant");
    expect(useDocStore.getState().settings.accent).toBe("#123456");

    useDocStore.getState().replaceDocument({
      source: "# New doc",
      settings: defaultSettings(),
    });
    expect(useDocStore.getState().docEpoch).toBe(s0 + 1);
    expect(useDocStore.getState().lastChangeOrigin).toBe("boot");
  });
});

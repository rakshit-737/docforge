import { describe, expect, it } from "vitest";
import { soundForKey } from "./sound-engine";

describe("sound-engine soundForKey", () => {
  it("maps printable keys, space, enter, tab, and delete distinctly", () => {
    expect(soundForKey("a")).toBe("key");
    expect(soundForKey(" ")).toBe("space");
    expect(soundForKey("Enter")).toBe("enter");
    expect(soundForKey("Backspace")).toBe("backspace");
    expect(soundForKey("Delete")).toBe("backspace");
    expect(soundForKey("Tab")).toBe("tab");
  });

  it("ignores non-typing modifier/navigation keys", () => {
    expect(soundForKey("Shift")).toBeNull();
    expect(soundForKey("Control")).toBeNull();
    expect(soundForKey("ArrowUp")).toBeNull();
  });
});

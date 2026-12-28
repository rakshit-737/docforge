import { describe, expect, it } from "vitest";
import {
  cleanProseForSpeech,
  isLikelyRoboticVoice,
  looksLikeCode,
  pickBestSpeechVoice,
  rankSpeechVoices,
} from "./pace-voices";

describe("pace-voices ranking", () => {
  it("picks natural/neural voices over alphabetical novelty or espeak voices", () => {
    const voices = [
      { voiceURI: "albert", name: "Albert", lang: "en-US" },
      { voiceURI: "espeak", name: "English (America)", lang: "en-US" },
      { voiceURI: "bad", name: "Bad News", lang: "en-US" },
      { voiceURI: "aria", name: "Microsoft Aria Online (Natural)", lang: "en-US" },
      { voiceURI: "google", name: "Google UK English Female", lang: "en-GB" },
    ];
    expect(pickBestSpeechVoice(voices)?.voiceURI).toBe("aria");
    expect(
      rankSpeechVoices(voices)
        .slice(0, 2)
        .map((v) => v.voiceURI),
    ).toEqual(["aria", "google"]);
  });

  it("flags espeak and novelty voices as robotic", () => {
    expect(isLikelyRoboticVoice({ voiceURI: "e", name: "eSpeak-NG en-us", lang: "en-US" })).toBe(
      true,
    );
    expect(isLikelyRoboticVoice({ voiceURI: "s", name: "Samantha", lang: "en-US" })).toBe(false);
  });
});

describe("pace-voices prose vs code detection", () => {
  it("detects pseudocode/code lines", () => {
    expect(
      looksLikeCode("while lo <= hi do\n    mid <- (lo + hi) / 2\n    if A[mid] == key then"),
    ).toBe(true);
  });

  it("treats normal PDF prose and paragraphs as prose", () => {
    expect(
      looksLikeCode(
        "Software that handles your writing ought to behave like paper: fast to open, quiet while you think.",
      ),
    ).toBe(false);
  });
});

describe("pace-voices cleanProseForSpeech", () => {
  it("strips Markdown markers while keeping natural punctuation", () => {
    expect(cleanProseForSpeech("## **Local** by default")).toBe("Local by default");
    expect(cleanProseForSpeech("See [DocForge](https://example.com) — it works.")).toBe(
      "See DocForge — it works.",
    );
    expect(cleanProseForSpeech("[pagebreak]")).toBe("");
    expect(cleanProseForSpeech("Cover · Contents · Export")).toBe("Cover, Contents, Export");
  });
});

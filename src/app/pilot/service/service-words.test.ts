import { describe, expect, it } from "vitest";
import type { ServiceCommand } from "@/domains/custody/physical-command";
import { bottleStatusWord, differenceWords, entrySummary, plural, readableTime, refsFor, shortRef, timeInSentence, vintageWord } from "./service-words";

describe("plain service words", () => {
  const now = new Date(2026, 11, 22, 20, 0);
  it("reads times as today, yesterday or a short date, never as an ISO string", () => {
    expect(readableTime(new Date(2026, 11, 22, 18, 42).toISOString(), now)).toMatch(/^Today, 6:42\s?PM$/i);
    expect(readableTime(new Date(2026, 11, 21, 9, 5).toISOString(), now)).toMatch(/^Yesterday, 9:05\s?AM$/i);
    const older = readableTime(new Date(2026, 11, 14, 12, 0).toISOString(), now);
    expect(older).toContain("Dec"); expect(older).not.toContain("2026"); expect(older).not.toContain("T");
    expect(readableTime(new Date(2025, 0, 3, 12, 0).toISOString(), now)).toContain("2025");
    expect(readableTime(null, now)).toBe("time unknown"); expect(readableTime("not a time", now)).toBe("time unknown");
  });
  it("keeps a time lower case inside a sentence", () => {
    expect(timeInSentence(new Date(2026, 11, 22, 18, 42).toISOString(), now)).toMatch(/^today, 6:42\s?PM$/i);
    expect(timeInSentence(new Date(2026, 11, 22, 18, 42).toISOString(), now)).toContain("today,");
    expect(timeInSentence(new Date(2026, 11, 14, 12, 0).toISOString(), now)).toContain("Dec");
  });
  it("says what a confirmed entry did", () => {
    const words = (command: object) => entrySummary(command as ServiceCommand, "Rosé");
    expect(words({ kind: "pour", amountMl: 150 })).toBe("150 ml poured from Rosé");
    expect(words({ kind: "waste", amountMl: 30 })).toBe("30 ml of Rosé wasted");
    expect(words({ kind: "undo", restoreMl: 150 })).toBe("150 ml put back in Rosé");
    expect(words({ kind: "write_off" })).toBe("Rosé written off"); expect(words({ kind: "sell_bottle" })).toBe("Whole bottle of Rosé sold");
    expect(words({ kind: "open" })).toBe("Rosé opened"); expect(words({ kind: "close" })).toBe("Rosé closed");
  });
  it("explains differences in words with the right unit", () => {
    expect(differenceWords(5, 5, "bottle")).toBe("As expected");
    expect(differenceWords(7, 5, "bottle")).toBe("2 bottles more than expected");
    expect(differenceWords(4, 5, "bottle")).toBe("1 bottle fewer than expected");
    expect(differenceWords(360, 400, "ml")).toBe("40 ml less than expected");
    expect(differenceWords(410, 400, "ml")).toBe("10 ml more than expected");
  });
  it("names bottle states, vintages and short references the same way everywhere", () => {
    expect(bottleStatusWord("open")).toBe("Open"); expect(bottleStatusWord("sealed")).toBe("Sealed"); expect(bottleStatusWord("closed")).toBe("Finished");
    expect(vintageWord({ vintageKind: "non_vintage", vintageYear: null })).toBe("NV");
    expect(vintageWord({ vintageKind: "year", vintageYear: 2019 })).toBe("2019");
    expect(vintageWord({ vintageKind: "unknown", vintageYear: null })).toBe("Vintage unknown");
    expect(shortRef("00000000-0000-4000-8000-000000abc123")).toBe("abc123");
    expect(plural(1, "bottle")).toBe("1 bottle"); expect(plural(3, "bottle")).toBe("3 bottles");
  });
  it("lengthens references until no two in a list read the same", () => {
    const a = "00000000-0000-4000-8000-1a0000123456", b = "00000000-0000-4000-8000-1b0000123456";
    expect(refsFor([a])(a)).toBe("123456");
    const ref = refsFor([a, b, a]);
    expect(ref(a)).not.toBe(ref(b)); expect(a.endsWith(ref(a))).toBe(true);
    expect(refsFor([])(a)).toBe("123456");
  });
});

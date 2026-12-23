import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { priority } from "./contract";
import { causeWords, gapWords, mlWords, plainReason, reportNotes, venueTime, wineCount } from "./plain-words";

describe("plain words for a count comparison", () => {
  it("has its own words for every cause the comparison can give, and a fallback for one it can’t", () => {
    const words = priority.map(causeWords);
    expect(words).not.toContain("another entry");
    expect(new Set(words).size).toBe(priority.length);
    for (const text of words) expect(text).not.toMatch(/_|\b(?:POS|window|cutoff|receipt|package)\b/i);
    expect(causeWords("added_later")).toBe("another entry");
    expect(causeWords("constructor")).toBe("another entry");
  });
  it("says amounts, gaps and counts of wines", () => {
    expect([mlWords(2250), gapWords(-2250), gapWords(20), wineCount(1), wineCount(3)]).toEqual(["2,250 ml", "2,250 ml short", "20 ml over", "1 wine", "3 wines"]);
  });
  it("shows a time in the zone it is given, and nothing for one it can’t read", () => {
    const plain = (value: string | null) => value?.replace(/\s/g, " ");
    expect(plain(venueTime("2026-12-22T03:24:00.000000Z", "UTC"))).toBe("Dec 22, 3:24 AM");
    expect(plain(venueTime("2026-12-22T03:24:00.000000Z", "America/New_York"))).toBe("Dec 21, 10:24 PM");
    expect(venueTime("2026-12-22T03:24:00Z")).toBe(venueTime("2026-12-22T03:24:00Z", Intl.DateTimeFormat().resolvedOptions().timeZone));
    expect(venueTime("soon", "UTC")).toBeNull();
    expect(venueTime("2026-12-22T03:24:00Z", "Nowhere/Real")).toBeNull();
  });
  it("drops the ending every reason shares, and leaves the report only what its wines don’t say", () => {
    expect(plainReason("Two counts of this wine carry the same time, so expected stock and variance are unavailable.")).toBe("Two counts of this wine carry the same time.");
    expect(reportNotes("It was undone, so expected stock and variance are unavailable for it. A later delivery is left out.", [{ message: "It was undone, so expected stock and variance are unavailable for it." }])).toEqual(["A later delivery is left out."]);
    expect(reportNotes("Reconciliation is unavailable because history is incomplete.", [])).toEqual([]);
    expect(reportNotes(undefined, [])).toEqual([]);
  });
  it.each([
    ["No committed closing count session was found for this venue, so closing-shift reconciliation is unavailable.", "No count has been recorded here."],
    ["No committed closing count session matched the requested cutoff, so expected stock and variance are unavailable.", "No count was recorded at that time."],
    ["The closing count session has no counted packages in scope.", "The last count had no wines in it."],
    ["Opening count is missing for this package, so expected stock and variance are unavailable.", "There’s no earlier count to compare it with."],
    ["Opening count is missing for every package in the closing count, so expected stock and variance are unavailable.", "There’s no earlier count to compare it with."],
    ["Opening count is missing for this package, and too much has changed since to check whether its earlier deliveries were used up by then, so expected stock and variance are unavailable.", "There’s no earlier count of this wine, and too much has changed to check whether its earlier deliveries were used up."],
  ])("says “%s” in staff words", (reason, words) => {
    expect(plainReason(reason)).toBe(words);
    expect(reportNotes(reason, [])).toEqual([words]);
    expect(reportNotes(reason, [{ message: reason }])).toEqual([]);
  });
  it("imports nothing, so the browser can load it without Node’s crypto", () => {
    expect(readFileSync("src/domains/pilot/reconciliation/plain-words.ts", "utf8")).not.toMatch(/^\s*import\b|\bfrom\s+["']/m);
  });
});

import { describe, expect, it } from "vitest";
import { fromLocalInput, toLocalInput } from "@/lib/pilot/local-datetime";
import { factsLine, notedWords, reasonWords } from "./discovery-words";

describe("discovery words", () => {
  it("says which of two repeated hours was noted, and only then", () => {
    const zone = process.env.TZ; process.env.TZ = "America/Los_Angeles";
    try {
      expect(notedWords("2026-11-01T08:30:00Z")).toMatch(/, before the clocks went back$/);
      expect(notedWords("2026-11-01T09:30:00Z")).toMatch(/, after the clocks went back$/);
      expect(notedWords("2026-11-01T12:30:00Z")).not.toContain("clocks");
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
  });
  it("round-trips a noted time through the local date field without losing the instant", () => {
    const iso = "2026-10-10T12:00:00.000Z";
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
    expect(toLocalInput("not a date")).toBe("");
    expect(fromLocalInput("")).toBe("");
  });
  it("reads facts and reasons in plain words, never raw codes", () => {
    expect(factsLine({ grapes: ["Syrah"], style: "rose", sweetness: "off_dry", body: "full" })).toBe("Syrah · rosé · off-dry · full body");
    expect(factsLine({ grapes: [], style: null, sweetness: null, body: null })).toBe("No facts given");
    expect(reasonWords("missing_token")).not.toMatch(/_/);
    expect(reasonWords("some_new_code")).not.toContain("some_new_code");
  });
});

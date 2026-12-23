import { describe, expect, it } from "vitest";
import {
  BOTTLE_PRESETS, bottleTenthMarks, parseWholeCount, partialBottleMl, recentEntryValue, recordRecentCountEntry, stepBottleTenths, sealedStepFits, stepSealedCount,
  type RecentCountEntry,
} from "./count-fast-entry";

const whole = /^(0|[1-9][0-9]*)$/;

describe("parseWholeCount", () => {
  it("accepts only whole digit strings", () => {
    expect(parseWholeCount("0")).toBe(0); expect(parseWholeCount("012")).toBe(12);
    for (const bad of ["", " 1", "1.5", "-1", "1e3", "abc", "12345678901"]) expect(parseWholeCount(bad)).toBeNull();
  });
});

describe("stepSealedCount", () => {
  it("steps valid counts by each delta", () => {
    expect(stepSealedCount("5", 1, 1000)).toBe("6"); expect(stepSealedCount("5", 6, 1000)).toBe("11");
    expect(stepSealedCount("5", 12, 1000)).toBe("17"); expect(stepSealedCount("5", -1, 1000)).toBe("4");
  });
  it("counts from zero for empty or invalid text and returns 0 for -1", () => {
    for (const base of ["", "abc", "1.5", "-3"]) {
      expect(stepSealedCount(base, 1, 1000)).toBe("1"); expect(stepSealedCount(base, 6, 1000)).toBe("6");
      expect(stepSealedCount(base, 12, 1000)).toBe("12"); expect(stepSealedCount(base, -1, 1000)).toBe("0");
    }
  });
  it("keeps an explicit zero and never goes below 0 or above max", () => {
    expect(stepSealedCount("0", -1, 1000)).toBe("0"); expect(stepSealedCount("1", -1, 1000)).toBe("0");
    expect(stepSealedCount("995", 12, 1000)).toBe("1000"); expect(stepSealedCount("1000", 1, 1000)).toBe("1000");
    expect(stepSealedCount("2000", 1, 1000)).toBe("1000"); expect(stepSealedCount("2000", -1, 1000)).toBe("1000");
    expect(stepSealedCount("", 12, 5)).toBe("5");
  });
  it("always returns a whole string inside the range", () => {
    for (const base of ["", "0", "1", "7", "999", "1000", "x"]) for (const delta of [-1, 1, 6, 12]) {
      const next = stepSealedCount(base, delta, 1000);
      expect(next).toMatch(whole); expect(Number(next)).toBeGreaterThanOrEqual(0); expect(Number(next)).toBeLessThanOrEqual(1000);
    }
  });
});

describe("partialBottleMl", () => {
  const ml = (capacity: number) => BOTTLE_PRESETS.map(preset => partialBottleMl(preset.numerator, preset.denominator, capacity));
  it("rounds each preset to whole ml for 750 and 1500 ml bottles", () => {
    expect(ml(750)).toEqual(["0", "188", "375", "563", "750"]);
    expect(ml(1500)).toEqual(["0", "375", "750", "1125", "1500"]);
    expect(ml(375)).toEqual(["0", "94", "188", "281", "375"]);
  });
  it("never returns decimals, NaN, negatives or more than capacity", () => {
    expect(partialBottleMl(-1, 4, 750)).toBe("0"); expect(partialBottleMl(5, 4, 750)).toBe("750");
    expect(partialBottleMl(1, 0, 750)).toBe("0"); expect(partialBottleMl(Number.NaN, 4, 750)).toBe("0");
    expect(partialBottleMl(1, 2, Number.NaN)).toBe("0"); expect(partialBottleMl(1, 2, -750)).toBe("0");
    for (const capacity of [187, 375, 500, 700, 750, 1000, 1500, 3000]) for (let tenth = 0; tenth <= 10; tenth++) {
      const value = partialBottleMl(tenth, 10, capacity);
      expect(value).toMatch(whole); expect(Number(value)).toBeLessThanOrEqual(capacity);
    }
  });
});

describe("stepBottleTenths", () => {
  it("moves between tenth marks", () => {
    expect(bottleTenthMarks(750)).toEqual([0, 75, 150, 225, 300, 375, 450, 525, 600, 675, 750]);
    expect(stepBottleTenths("375", 1, 750)).toBe("450"); expect(stepBottleTenths("375", -1, 750)).toBe("300");
    expect(stepBottleTenths("375", 2, 750)).toBe("525");
  });
  it("moves a value between marks to the nearest mark in that direction", () => {
    expect(stepBottleTenths("563", 1, 750)).toBe("600"); expect(stepBottleTenths("563", -1, 750)).toBe("525");
    expect(stepBottleTenths("38", -1, 375)).toBe("0"); expect(stepBottleTenths("38", 1, 375)).toBe("75");
  });
  it("clamps at empty and full and treats empty text as 0", () => {
    expect(stepBottleTenths("0", -1, 750)).toBe("0"); expect(stepBottleTenths("750", 1, 750)).toBe("750");
    expect(stepBottleTenths("9999", -1, 750)).toBe("750"); expect(stepBottleTenths("", 1, 750)).toBe("75");
    expect(stepBottleTenths("", -1, 750)).toBe("0"); expect(stepBottleTenths("abc", 1, 1500)).toBe("150");
  });
});

describe("sealedStepFits", () => {
  it("allows a step only when it changes the count by all it says", () => {
    expect(sealedStepFits("995", 12, 1000)).toBe(false); expect(sealedStepFits("988", 12, 1000)).toBe(true);
    expect(sealedStepFits("0", -1, 1000)).toBe(false); expect(sealedStepFits("", -1, 1000)).toBe(false); expect(sealedStepFits("", 6, 1000)).toBe(true);
  });
});

describe("recordRecentCountEntry", () => {
  const entry = (key: string, value = "1"): RecentCountEntry => ({ key, wine: `Wine ${key}`, place: "Bin", value, unit: "pkg" });
  it("keeps newest first, one entry per key, at most five", () => {
    let entries: RecentCountEntry[] = [];
    for (const key of ["a", "b", "c", "d", "e", "f"]) entries = recordRecentCountEntry(entries, entry(key));
    expect(entries.map(item => item.key)).toEqual(["f", "e", "d", "c", "b"]);
    const before = entries;
    entries = recordRecentCountEntry(entries, entry("c", "9"));
    expect(entries.map(item => item.key)).toEqual(["c", "f", "e", "d", "b"]); expect(entries[0].value).toBe("9");
    expect(before.map(item => item.key)).toEqual(["f", "e", "d", "c", "b"]);
    expect(recordRecentCountEntry(entries, entry("z"), 2).map(item => item.key)).toEqual(["z", "c"]);
  });
  it("formats ml and sealed bottle values", () => {
    expect(recentEntryValue({ value: "375", unit: "ml" })).toBe("375 ml"); expect(recentEntryValue({ value: "6", unit: "pkg" })).toBe("6 sealed");
    expect(recentEntryValue({ value: "", unit: "pkg" })).toBe("no number");
  });
});

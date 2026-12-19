import { describe, expect, it } from "vitest";
import { entryAfterSave, withEntry } from "./count-entries";
import { sampleCellar } from "./sample-cellar";
import { proposal } from "./stock";
import type { CountEntry } from "./types";

const wines = sampleCellar(2030);
const wine = wines.find((item) => item.bin === "D1")!;

describe("entryAfterSave", () => {
  it("marks a confirmed count submitted and drops an entry a sealed-stock change made stale", () => {
    const prior: CountEntry = { expected: wine.bottles, value: wine.bottles + 2, reason: "New delivery" };
    expect(entryAfterSave(proposal(wines, wine.id, "count", wine.bottles + 2)!, prior)).toEqual({ ...prior, submitted: true });
    expect(entryAfterSave(proposal(wines, wine.id, "drink", 1)!, prior)).toBeUndefined();
    expect(entryAfterSave(proposal(wines, wine.id, "drink", 1)!, undefined)).toBeUndefined();
  });
});

describe("withEntry", () => {
  it("adds, replaces and removes an entry without touching the input", () => {
    const entry: CountEntry = { expected: 3, value: 4, reason: "" };
    const added = withEntry({}, "x", entry);
    expect(added).toEqual({ x: entry });
    expect(withEntry(added, "x", undefined)).toEqual({});
    const empty = {};
    expect(withEntry(empty, "x", undefined)).toBe(empty);
  });
});

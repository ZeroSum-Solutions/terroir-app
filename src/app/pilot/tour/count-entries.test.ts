import { describe, expect, it } from "vitest";
import { entryAfterSave, withEntry } from "./count-entries";
import { sampleCellar } from "./sample-cellar";
import { proposal } from "./stock";
import type { CountEntry } from "./types";

const wines = sampleCellar(2030);
const wine = wines.find((item) => item.bin === "D1")!;

describe("entryAfterSave", () => {
  it("marks a confirmed count submitted against the stock it replaced", () => {
    const prior: CountEntry = { expected: wine.bottles + 1, value: wine.bottles + 2, reason: "New delivery" };
    expect(entryAfterSave(proposal(wines, wine.id, "count", wine.bottles + 2)!, prior))
      .toEqual({ ...prior, expected: wine.bottles, submitted: true });
  });

  it("keeps a typed draft when another change moves sealed stock, and drops a saved count", () => {
    const draft: CountEntry = { expected: wine.bottles, value: wine.bottles + 2, reason: "New delivery" };
    const drink = proposal(wines, wine.id, "drink", 1)!;
    expect(entryAfterSave(drink, draft)).toBe(draft);
    expect(entryAfterSave(drink, { ...draft, submitted: true })).toBeUndefined();
    expect(entryAfterSave(drink, undefined)).toBeUndefined();
  });

  it("leaves an entry alone when the change does not move sealed stock", () => {
    const open = wines.find((item) => item.remaining > 0)!;
    const draft: CountEntry = { expected: open.bottles, value: open.bottles, reason: "" };
    expect(entryAfterSave(proposal(wines, open.id, "pour", 75)!, draft)).toBe(draft);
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

import { describe, expect, it } from "vitest";
import { sampleCellar } from "./sample-cellar";
import { proposal } from "./stock";
import type { CountEntries, CountEntry } from "./types";
import { entriesAfterUndo, entryAfterSave, undoneNotice, withEntry } from "./undo-entries";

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

describe("entriesAfterUndo", () => {
  it("brings the counted figure back when nothing was typed after the confirm", () => {
    const change = proposal(wines, wine.id, "count", wine.bottles + 2)!;
    const prior: CountEntry = { expected: wine.bottles, value: wine.bottles + 2, reason: "New delivery" };
    const after = entryAfterSave(change, prior);
    const entries: CountEntries = withEntry({}, wine.id, after);
    expect(entriesAfterUndo(entries, change, { prior, after })[wine.id]).toBe(prior);
  });

  it("keeps a draft typed after the confirm and re-bases it on the restored stock", () => {
    const change = proposal(wines, wine.id, "count", wine.bottles + 2)!;
    const prior: CountEntry = { expected: wine.bottles, value: wine.bottles + 2, reason: "New delivery" };
    const after = entryAfterSave(change, prior);
    const draft: CountEntry = { expected: wine.bottles + 2, value: wine.bottles + 5, reason: "", submitted: false };
    const result = entriesAfterUndo({ [wine.id]: draft }, change, { prior, after });
    expect(result[wine.id]).toEqual({ ...draft, expected: wine.bottles });
  });

  it("drops a reason when re-basing moves the draft to the other side of the stock", () => {
    const change = proposal(wines, wine.id, "count", wine.bottles + 2)!;
    const prior: CountEntry = { expected: wine.bottles, value: wine.bottles + 2, reason: "New delivery" };
    const trail = { prior, after: entryAfterSave(change, prior) };
    // Typed short of the confirmed figure, so a shortfall reason; after Undo it is a surplus.
    const short: CountEntry = { expected: wine.bottles + 2, value: wine.bottles + 1, reason: "Breakage", submitted: false };
    expect(entriesAfterUndo({ [wine.id]: short }, change, trail)[wine.id]).toEqual({ ...short, expected: wine.bottles, reason: "" });
    // Still a surplus after Undo, so the reason stays.
    const extra: CountEntry = { expected: wine.bottles + 2, value: wine.bottles + 4, reason: "New delivery", submitted: false };
    expect(entriesAfterUndo({ [wine.id]: extra }, change, trail)[wine.id]).toEqual({ ...extra, expected: wine.bottles });
  });

  it("restores an entry that a logged bottle dropped, and keeps a count typed after the bottle", () => {
    const change = proposal(wines, wine.id, "drink", 1)!;
    const prior: CountEntry = { expected: wine.bottles, value: wine.bottles - 3, reason: "Breakage" };
    const trail = { prior, after: entryAfterSave(change, prior) };
    expect(entriesAfterUndo({}, change, trail)[wine.id]).toBe(prior);

    const typed: CountEntry = { expected: wine.bottles - 1, value: 2, reason: "", submitted: false };
    expect(entriesAfterUndo({ [wine.id]: typed }, change, trail)[wine.id]).toEqual({ ...typed, expected: wine.bottles });
  });

  it("leaves other wines and unrelated entries alone", () => {
    const change = proposal(wines, wine.id, "drink", 1)!;
    const other: CountEntry = { expected: 3, value: 3, reason: "", submitted: true };
    const entries: CountEntries = { B1: other };
    expect(entriesAfterUndo(entries, change, {})).toBe(entries);
  });
});

describe("undoneNotice", () => {
  it("says in plain words where the stock stands after the undo", () => {
    expect(undoneNotice(proposal(wines, wine.id, "drink", 1)!)).toBe(`Undone. Bin D1 is back to ${wine.bottles} sealed bottles.`);
    const open = wines.find((item) => item.remaining > 0)!;
    expect(undoneNotice(proposal(wines, open.id, "pour", 100)!)).toBe(
      `Undone. Bin ${open.bin} is back to ${open.remaining} ml left in the open bottle.`,
    );
  });
});

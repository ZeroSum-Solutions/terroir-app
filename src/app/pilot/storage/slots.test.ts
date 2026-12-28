import { describe, expect, it } from "vitest";

import type { Row, StoredBottle } from "@/domains/pilot/storage/port";
import { byWine, freeFrom, goesOn, inOpening, reversed, roomIn, shortWords, wineWords, type InSlot } from "./slots";

const row = (patch: Partial<Row> = {}): Row => ({ columns: 3, holds: 1, pile: false, missing: [], height: 10, ...patch });
const wine = (patch: Partial<StoredBottle> = {}): StoredBottle => ({
  bottleId: crypto.randomUUID(), packageId: "one", producerName: "Test producer", wineName: "Test wine", vintageKind: "year", vintageYear: 2019, volumeMl: 750, ...patch,
});
const at = (one: number, column: number, place: number | null = 1): InSlot => ({ bottle: wine(), row: one, column, place });
const spots = (free: { row: number; column: number; place: number | null }[]) => free.map(({ row: one, column, place }) => [one, column, place]);

describe("the free slots", () => {
  const rows = [row({ missing: [2] }), row({ holds: 2 }), row({ columns: 1, holds: 4, pile: true })];
  it("go to the right, from the front to the back, and then down row by row", () => {
    expect(spots(freeFrom(rows, [at(1, 3), at(2, 1, 1), at(2, 2, 2), at(3, 1, null)], { row: 1, column: 1 }))).toEqual([
      [1, 1, 1], [2, 1, 2], [2, 2, 1], [2, 3, 1], [2, 3, 2], [3, 1, null], [3, 1, null], [3, 1, null],
    ]);
  });
  it("start at the opening that was pressed, and never go back up", () => {
    expect(spots(freeFrom(rows, [], { row: 2, column: 3 })).slice(0, 3)).toEqual([[2, 3, 1], [2, 3, 2], [3, 1, null]]);
  });
  it("are never more than one command can fill", () => {
    expect(freeFrom([row({ columns: 2, holds: 100, pile: true })], [at(1, 1, null)], { row: 1, column: 1 })).toHaveLength(100);
  });
  it("of one opening are what is left in it", () => {
    expect(spots(roomIn(rows, [at(2, 1, 2)], { row: 2, column: 1 }))).toEqual([[2, 1, 1]]);
    expect(roomIn(rows, [at(1, 1)], { row: 1, column: 1 })).toEqual([]);
  });
});

it("lists the bottles of an opening from the front to the back", () => {
  expect(inOpening([at(1, 1, 3), at(1, 2), at(1, 1, 1), at(2, 1)], { row: 1, column: 1 }).map(({ place }) => place)).toEqual([1, 3]);
});

it("lists a pile by name", () => {
  const pile = ["Red", "Amber", "Red"].map((wineName) => ({ ...at(1, 1, null), bottle: wine({ wineName }) }));
  expect(inOpening(pile, { row: 1, column: 1 }).map(({ bottle }) => bottle.wineName)).toEqual(["Amber", "Red", "Red"]);
});

it("turns moves round, so that everything is as it was", () => {
  const [a, b, c] = [{ row: 1, column: 1, place: 1 }, { row: 2, column: 2, place: null }, { row: 3, column: 3, place: 2 }];
  expect(reversed([{ bottleId: "x", from: { unitId: "u", ...a }, to: b }, { bottleId: "y", from: null, to: c }, { bottleId: "z", from: { unitId: "u", ...a }, to: null }], "u")).toEqual([
    { bottleId: "x", from: { unitId: "u", ...b }, to: a }, { bottleId: "y", from: { unitId: "u", ...c }, to: null }, { bottleId: "z", from: null, to: a },
  ]);
});

it.each<[string, Partial<StoredBottle>]>([
  ["Test producer, Test wine 2019", {}], ["Test producer, Test wine NV, 1.5 L", { vintageKind: "non_vintage", vintageYear: null, volumeMl: 1_500 }],
  ["Test producer, Test wine, vintage unknown, 375 ml", { vintageKind: "unknown", vintageYear: null, volumeMl: 375 }],
])("says a wine as “%s”", (words, patch) => { expect(wineWords(wine(patch))).toBe(words); });

it("cuts the middle of a long name for a small line, and never the vintage or the size", () => {
  const long = { producerName: "Domaine de la Montagne-Test", wineName: "Grande Cuvée du Test" };
  expect([2015, 2016].map((vintageYear) => shortWords({ bottle: wine({ ...long, vintageYear, volumeMl: 1500 }) }))).toEqual([
    "Domaine de la Monta…Grande Cuvée du Test 2015, 1.5 L", "Domaine de la Monta…Grande Cuvée du Test 2016, 1.5 L",
  ]);
  const [one, other] = ["First Slope of the Upper Test", "First Slope of the Lower Test"].map((wineName) => shortWords({ bottle: wine({ wineName }) }));
  expect(one).not.toBe(other);
  expect(shortWords({ bottle: wine() })).toBe("Test producer, Test wine 2019");
});

it("knows that the next page can have more of the last wine, in every size", () => {
  const rows = [wine({ wineName: "Another" }), wine({ volumeMl: 1500 }), wine()].map((bottle) => ({ bottle }));
  expect(rows.map((one) => goesOn([one], rows))).toEqual([false, true, true]);
});

it("puts the same wine, vintage and size together, in the order they came", () => {
  const rows = ["one", "two", "one"].map((packageId) => ({ bottle: wine({ packageId, wineName: packageId }) }));
  expect(byWine(rows).map(({ packageId, rows: same }) => [packageId, same.length])).toEqual([["one", 2], ["two", 1]]);
});

it("shows a wine that was recorded twice as one wine, since nobody can tell the two apart", () => {
  const rows = ["one", "two", "one"].map((packageId) => ({ bottle: wine({ packageId }) }));
  expect(byWine(rows).map(({ words, rows: same }) => [words, same.length])).toEqual([["Test producer, Test wine 2019", 3]]);
});

it("keeps two wines apart that only read the same", () => {
  const rows = [wine({ producerName: "Estate, North", wineName: "Reserve" }), wine({ packageId: "two", producerName: "Estate", wineName: "North, Reserve" })].map((bottle) => ({ bottle }));
  expect(byWine(rows).map(({ packageId, rows: same }) => [packageId, same.length])).toEqual([["one", 1], ["two", 1]]);
});

it("names a wine by its newest row, when its year was corrected between two pages", () => {
  const rows = [2015, 2020].map((vintageYear) => ({ bottle: wine({ vintageYear }) }));
  const [{ words, rows: same }, ...others] = byWine(rows);
  expect([words, others, goesOn(same, rows)]).toEqual(["Test producer, Test wine 2020", [], true]);
});

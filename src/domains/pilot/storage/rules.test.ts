import { describe, expect, it } from "vitest";

import { canHoldGrid, hasSlot, matchesSearch, searchText, slotAfter, slotCount, slotName } from "./rules";
import type { Address, Corners, NewRow, Row, StoredBottle } from "./port";

const row = (columns: number, more: Partial<Row> = {}): Row => ({ columns, holds: 1, pile: false, missing: [], height: 10, ...more });
const from = (source: number | null, base: Row, shift = 0): NewRow => ({ ...base, from: source === null ? null : { row: source, shift } });
const at = (line: number, column: number, place: number | null = 1): Address => ({ row: line, column, place });

describe("slots", () => {
  const rows = [row(6), row(3, { holds: 2, missing: [2] }), row(4, { holds: 20, pile: true, missing: [1, 4] })];

  it("counts every place, and leaves out the columns with no opening", () => {
    expect(slotCount(rows)).toBe(6 + 2 * 2 + 2 * 20);
    expect(slotCount([])).toBe(0);
  });

  it.each([
    [at(1, 1), true], [at(1, 6), true], [at(2, 3, 2), true], [at(3, 2, null), true],
    // No such row, column or place.
    [at(0, 1), false], [at(4, 1), false], [at(-1, 1), false], [at(1, 0), false], [at(1, 7), false], [at(1, 1, 2), false], [at(1, 1, 0), false], [at(2, 1, 3), false],
    // A column with no opening.
    [at(2, 2), false], [at(3, 1, null), false],
    // A pile has no places, and every other opening does.
    [at(3, 2, 1), false], [at(1, 1, null), false],
    // Only whole numbers.
    [at(1.5, 1), false], [at(1, 1.5), false], [at(2, 1, 1.5), false],
  ])("%j is a slot: %s", (address, expected) => {
    expect(hasSlot(rows, address)).toBe(expected);
  });

  it("names a slot in whole words, with the depth only where there is one", () => {
    const deep = [row(4), row(4, { holds: 2 }), row(4, { holds: 3 }), row(4, { holds: 2, pile: true })];
    expect(slotName(deep, at(1, 4))).toBe("Row 1, column 4");
    expect([1, 2].map((place) => slotName(deep, at(2, 4, place)))).toEqual(["Row 2, column 4, front", "Row 2, column 4, back"]);
    expect([1, 2, 3].map((place) => slotName(deep, at(3, 1, place)).split(", ")[2])).toEqual(["front", "middle", "back"]);
    expect(slotName(deep, at(4, 2, null))).toBe("Row 4, column 2");
  });
});

describe("a bottle's slot after the rows changed", () => {
  const deep = row(4, { holds: 2 });
  const pile = row(4, { holds: 12, pile: true });

  it.each<[string, Row[], NewRow[], Address, Address | null]>([
    ["stays when nothing changed", [row(4)], [from(1, row(4))], at(1, 3), at(1, 3)],
    ["goes down with its row when one is added on top", [row(4)], [from(null, row(4)), from(1, row(4))], at(1, 3), at(2, 3)],
    ["goes right with a column added on the left", [row(4)], [from(1, row(5), 1)], at(1, 3), at(1, 4)],
    ["stays with a column added on the right", [row(4)], [from(1, row(5))], at(1, 4), at(1, 4)],
    ["goes left when a column on the left is taken away", [row(4)], [from(1, row(3), -1)], at(1, 4), at(1, 3)],
    ["is lost with a column taken away on the left", [row(4)], [from(1, row(3), -1)], at(1, 1), null],
    ["is lost with a column taken away on the right", [row(4)], [from(1, row(3))], at(1, 4), null],
    ["is lost when its opening is", [row(4)], [from(1, row(4, { missing: [3] }))], at(1, 3), null],
    ["is lost with its row", [row(4), row(4)], [from(1, row(4))], at(2, 1), null],
    ["is none when there was no such row", [row(4)], [from(2, row(4))], at(2, 1), null],
    ["is lost when a pile becomes a row with one in each opening", [pile], [from(1, row(4))], at(1, 2, null), null],
    ["follows two rows that change places", [row(4), row(4)], [from(2, row(4)), from(1, row(4))], at(1, 2), at(2, 2)],
    ["is lost at the back of a row that is less deep now", [deep], [from(1, row(4))], at(1, 2, 2), null],
    ["stays in front of it", [deep], [from(1, row(4))], at(1, 2, 1), at(1, 2, 1)],
    ["joins the pile when a deep row becomes one", [deep], [from(1, pile)], at(1, 2, 2), at(1, 2, null)],
    ["stays in a pile that holds less", [pile], [from(1, { ...pile, holds: 2 })], at(1, 2, null), at(1, 2, null)],
    ["is lost when a pile becomes a deep row", [pile], [from(1, deep)], at(1, 2, null), null],
    ["is none in a column that had no opening, also when it has one now", [row(4, { missing: [2] })], [from(1, row(4))], at(1, 2), null],
    ["is none left of the old columns", [row(4)], [from(1, row(5), 1)], at(1, 0), null],
    ["is none right of the old columns", [row(4)], [from(1, row(5))], at(1, 5), null],
    ["is none behind the old depth", [row(4)], [from(1, deep)], at(1, 2, 2), null],
    ["is none without a place in a row that was no pile", [row(4)], [from(1, pile)], at(1, 2, null), null],
  ])("%s", (_name, before, after, address, expected) => {
    expect(slotAfter(before, after, address)).toEqual(expected);
  });
});

describe("the grid on a photo", () => {
  const corners = (...points: [number, number][]) => points.map(([x, y]) => ({ x, y })) as unknown as Corners;

  it.each<[string, boolean, Corners]>([
    ["the whole photo", true, corners([0, 0], [10_000, 0], [10_000, 10_000], [0, 10_000])],
    ["a rack seen from the side", true, corners([1000, 1500], [8000, 2500], [8200, 7000], [900, 9000])],
    ["a photo taken on its side", true, corners([10_000, 0], [10_000, 10_000], [0, 10_000], [0, 0])],
    ["a rack that is cut off below", true, corners([500, 800], [9500, 800], [9500, 11_100], [500, 11_100])],
    ["the smallest", true, corners([0, 0], [200, 0], [200, 200], [0, 200])],
    ["one smaller than that", false, corners([0, 0], [199, 0], [199, 200], [0, 200])],
    ["a mirror image", false, corners([10_000, 0], [0, 0], [0, 10_000], [10_000, 10_000])],
    ["crossed sides", false, corners([0, 0], [10_000, 10_000], [10_000, 0], [0, 10_000])],
    ["the top left pushed inside", false, corners([8000, 8000], [10_000, 0], [10_000, 10_000], [0, 10_000])],
    ["the top right pushed inside", false, corners([0, 0], [2000, 8000], [10_000, 10_000], [0, 10_000])],
    ["the bottom right pushed inside", false, corners([0, 0], [10_000, 0], [2000, 2000], [0, 10_000])],
    ["the bottom left pushed inside", false, corners([0, 0], [10_000, 0], [10_000, 10_000], [8000, 2000])],
    ["three corners in one line", false, corners([0, 0], [5000, 0], [10_000, 0], [0, 10_000])],
    ["one point", false, corners([5, 5], [5, 5], [5, 5], [5, 5])],
  ])("%s: %s", (_name, expected, value) => {
    expect(canHoldGrid(value)).toBe(expected);
  });
});

describe("search", () => {
  const wine = (more: Partial<StoredBottle> = {}): StoredBottle => ({
    bottleId: "00000000-0000-4000-8000-000000000001", packageId: "00000000-0000-4000-8000-000000000002",
    producerName: "Château Exemple", wineName: "Cuvée d'Été", vintageKind: "year", vintageYear: 2019, volumeMl: 750, ...more,
  });

  it.each([
    ["chateau", true], ["CHÂTEAU", true], ["ete 2019 exemple", true], ["  cuvée   2019 ", true], ["019", true], ["exemple cuv", true], ["\u0301", true],
    ["2018", false], ["chateau autre", false], ["750", false],
  ])("%j finds it: %s", (search, expected) => {
    expect(matchesSearch(wine(), search)).toBe(expected);
  });

  it("finds an accent that was typed as its own character", () => {
    expect(matchesSearch(wine({ producerName: "Cha\u0302teau" }), "ch\u00e2teau")).toBe(true);
    expect(matchesSearch(wine(), "cha\u0302teau")).toBe(true);
  });

  it("finds a name with the apostrophe that a phone types, and the other way round", () => {
    for (const curly of ["\u2018", "\u2019", "\u02bc"]) {
      expect(matchesSearch(wine(), `d${curly}ete`)).toBe(true);
      expect(matchesSearch(wine({ wineName: `Clos d${curly}Exemple` }), "d'exemple")).toBe(true);
    }
  });

  it("finds every apostrophe, accent and joined sign in a name, not only the first or the common ones", () => {
    expect(matchesSearch(wine({ wineName: "L\u2019Esprit d\u2019Exemple" }), "l'esprit d'exemple")).toBe(true);
    expect(matchesSearch(wine({ producerName: "Cur\u00e9 de Fran\u00e7ois" }), "cure francois")).toBe(true);
    expect(matchesSearch(wine({ wineName: "Cuv\u00e9e \u2116 5" }), "no 5")).toBe(true);
  });

  it("finds a Greek name in capitals, also when the search ends in a sigma", () => {
    expect(matchesSearch(wine({ wineName: "Νάουσα" }), "ΝΑΟΥΣ")).toBe(true);
    expect(matchesSearch(wine({ wineName: "ΟΙΝΟΣ" }), "οίνος")).toBe(true);
    expect(searchText(wine({ wineName: "ΟΙΝΟΣ" }))).toBe("chateau exemple οινοσ 2019");
  });

  it("finds a Hebrew or an Arabic name with its vowel marks or without them", () => {
    for (const [marked, plain] of [["\u05d9\u05b7\u05d9\u05b4\u05df", "\u05d9\u05d9\u05df"], ["\u0646\u064e\u0628\u0650\u064a\u0630", "\u0646\u0628\u064a\u0630"]]) {
      expect(matchesSearch(wine({ wineName: marked }), plain!)).toBe(true);
      expect(matchesSearch(wine({ wineName: plain }), marked!)).toBe(true);
    }
  });

  it("knows a wine without a vintage, and says nothing for an unknown one", () => {
    const nonVintage = wine({ vintageKind: "non_vintage", vintageYear: null });
    expect([searchText(nonVintage), matchesSearch(nonVintage, "nv")]).toEqual(["chateau exemple cuvee d'ete nv", true]);
    expect(searchText(wine({ vintageKind: "unknown", vintageYear: null }))).toBe("chateau exemple cuvee d'ete ");
  });
});

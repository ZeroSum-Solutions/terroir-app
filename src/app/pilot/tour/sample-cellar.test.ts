import { describe, expect, it } from "vitest";
import { SAMPLE_COLLECTION, SAMPLE_VENUE, sampleCellar } from "./sample-cellar";

const YEAR = 2026;
const bucket = (from: number, until: number, year: number) =>
  until < year ? "past" : from > year ? "wait" : until <= year + 1 ? "last" : "open";

describe("sample cellar", () => {
  const wines = sampleCellar(YEAR);

  it("holds 18 wines in unique bins A01 to C06", () => {
    expect(wines).toHaveLength(18);
    expect(new Set(wines.map((w) => w.bin)).size).toBe(18);
    const bins = ["A", "B", "C"].flatMap((row) => [1, 2, 3, 4, 5, 6].map((n) => `${row}0${n}`));
    expect(wines.map((w) => w.bin)).toEqual(bins);
    for (const wine of wines) expect(wine.id).toBe(wine.bin);
  });

  it("marks every producer as sample data and keeps the numbers sane", () => {
    for (const wine of wines) {
      expect(wine.producer, wine.bin).toContain("Sample");
      expect(wine.cost, wine.bin).toBeLessThan(wine.price);
      expect(wine.glass === 0 || wine.glass > 0).toBe(true);
      expect(wine.from, wine.bin).toBeLessThanOrEqual(wine.until);
      expect(wine.vintage, wine.bin).toBeLessThanOrEqual(wine.from);
      expect(wine.remaining, wine.bin).toBeLessThanOrEqual(750);
      expect(Number.isInteger(wine.bottles) && wine.bottles >= 0).toBe(true);
      if (wine.remaining > 0) expect(wine.glass, wine.bin).toBeGreaterThan(0);
      expect(wine.note.length).toBeGreaterThan(0);
      expect(wine.pairing.length).toBeGreaterThan(0);
      expect(`${wine.name} ${wine.producer} ${wine.note} ${wine.pairing}`).not.toMatch(/@|\/photos/);
    }
  });

  it("keeps wine names clear of well-known label names", () => {
    // A short denylist of real label stems that earlier invented names echoed.
    const stems = /cloudy bay|cool bay|long ?ridge/i;
    for (const wine of wines) expect(`${wine.name} ${wine.producer}`, wine.bin).not.toMatch(stems);
  });

  it("anchors vintages and windows on the year passed in", () => {
    const later = sampleCellar(YEAR + 4);
    wines.forEach((wine, i) => {
      expect(later[i].vintage - wine.vintage).toBe(4);
      expect(later[i].from - wine.from).toBe(4);
      expect(later[i].until - wine.until).toBe(4);
      expect(bucket(later[i].from, later[i].until, YEAR + 4)).toBe(bucket(wine.from, wine.until, YEAR));
    });
  });

  it("covers every window bucket, open bottles, low stock, colours and countries", () => {
    const buckets = new Set(wines.map((w) => bucket(w.from, w.until, YEAR)));
    expect([...buckets].sort()).toEqual(["last", "open", "past", "wait"]);
    expect(wines.some((w) => w.until === YEAR)).toBe(true);
    const open = wines.filter((w) => w.remaining > 0);
    expect(open.length).toBeGreaterThanOrEqual(2);
    for (const w of open) expect(w.remaining).toBeGreaterThanOrEqual(150);
    expect(wines.filter((w) => w.bottles >= 1 && w.bottles <= 2).length).toBeGreaterThanOrEqual(2);
    expect(new Set(wines.map((w) => w.colour))).toEqual(new Set(["red", "white", "rose", "sparkling"]));
    expect(new Set(wines.map((w) => w.country)).size).toBeGreaterThanOrEqual(6);
  });

  it("returns a fresh list on every call", () => {
    const again = sampleCellar(YEAR);
    expect(again).toEqual(wines);
    expect(again[0]).not.toBe(wines[0]);
  });

  it("exports plain display labels", () => {
    expect(SAMPLE_VENUE).toBe("Sample venue");
    expect(SAMPLE_COLLECTION).toBe("Sample collection");
  });
});

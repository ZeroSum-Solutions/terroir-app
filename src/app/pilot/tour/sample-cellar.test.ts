import { describe, expect, it } from "vitest";
import { RACK_BINS, SAMPLE_COLLECTION, SAMPLE_PRODUCERS, SAMPLE_VENUE, sampleCellar } from "./sample-cellar";

const YEAR = 2026;
const bucket = (from: number, until: number, year: number) =>
  until < year ? "past" : from > year ? "wait" : until <= year + 1 ? "last" : "open";

describe("sample cellar", () => {
  const wines = sampleCellar(YEAR);

  it("holds 15 wines in unique bins of a four by five rack, with some bins empty", () => {
    expect(RACK_BINS).toHaveLength(20);
    expect(wines).toHaveLength(15);
    expect(new Set(wines.map((w) => w.bin)).size).toBe(15);
    for (const wine of wines) {
      expect(RACK_BINS, wine.bin).toContain(wine.bin);
      expect(wine.id).toBe(wine.bin);
    }
    expect(wines.map((w) => w.bin)).toEqual(RACK_BINS.filter((bin) => wines.some((w) => w.bin === bin)));
  });

  it("keeps the numbers sane", () => {
    for (const wine of wines) {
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

  it("uses only the coined producer and wine names", () => {
    const producers: readonly string[] = SAMPLE_PRODUCERS;
    for (const wine of wines) {
      expect(producers, wine.bin).toContain(wine.producer);
      // A coined name is one made-up word, never a descriptive place phrase.
      expect(wine.name, wine.bin).toMatch(/^[A-Z][a-z]+$/);
      expect(producers, wine.bin).not.toContain(wine.name);
    }
    expect(new Set(wines.map((w) => w.name)).size).toBe(wines.length);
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

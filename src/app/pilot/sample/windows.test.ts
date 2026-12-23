import { describe, expect, it } from "vitest";
import { sampleCellar } from "./sample-cellar";
import type { TourWine } from "./types";
import { insightsModel, LENSES, pct, plural, usd, windowState } from "./windows";

const YEAR = 2026;

const wine = (id: string, over: Partial<TourWine>): TourWine => ({
  id, bin: id, name: `Test ${id}`, producer: "Sample Test Estate", vintage: 2018,
  grape: "Merlot", region: "North", country: "Testland", colour: "red",
  bottles: 2, cost: 10, price: 30, glass: 0, remaining: 0, from: YEAR, until: YEAR + 4,
  note: "", pairing: "", ...over,
});

describe("formatting helpers", () => {
  it("formats plurals, percentages and dollars", () => {
    expect(plural(1, "wine")).toBe("1 wine");
    expect(plural(0, "wine")).toBe("0 wines");
    expect(pct(1, 4)).toBe(25);
    expect(pct(1, 0)).toBe(0);
    expect(usd.format(1250)).toBe("$1,250");
    expect(LENSES.map((l) => l.id)).toEqual(["window", "region", "grape"]);
  });
});

describe("windowState", () => {
  it("describes the window relative to the year passed in", () => {
    expect(windowState(wine("P", { from: 2010, until: 2020 }), YEAR)).toBe("Past since 2021");
    expect(windowState(wine("W", { from: 2030, until: 2040 }), YEAR)).toBe("Opens 2030");
    expect(windowState(wine("C", { from: 2020, until: YEAR }), YEAR)).toBe("Closes this year");
    expect(windowState(wine("O", { from: 2020, until: 2033 }), YEAR)).toBe("Open to 2033");
    expect(windowState(wine("C", { from: 2020, until: YEAR }), YEAR + 1)).toBe(`Past since ${YEAR + 1}`);
  });
});

describe("insightsModel", () => {
  const wines = [
    wine("P1", { from: YEAR - 6, until: YEAR - 1, bottles: 3, cost: 20, price: 50 }),
    wine("L1", { from: YEAR - 2, until: YEAR, bottles: 1, region: "South", country: "Otherland" }),
    wine("L2", { from: YEAR - 1, until: YEAR + 1, bottles: 4, grape: "Syrah" }),
    wine("O1", { from: YEAR - 1, until: YEAR + 5, bottles: 5, grape: "Syrah", region: "South" }),
    wine("W1", { from: YEAR + 2, until: YEAR + 8, bottles: 6 }),
  ];

  it("groups by window in a fixed order with year-relative copy", () => {
    const model = insightsModel(wines, "window", "bottles", false, YEAR);
    expect(model.groups.map((g) => g.key)).toEqual(["past", "last", "open", "wait"]);
    expect(model.groups.map((g) => g.label)).toEqual(["Past the window", "Last call", "In the window", "Still waiting"]);
    expect(model.groups[0].hint).toBe(`Closed before ${YEAR}`);
    expect(model.groups[1].hint).toBe(`Closes by ${YEAR + 1}`);
    expect(model.groups[1].wines.map((w) => w.id)).toEqual(["L1", "L2"]);
    expect(model.groups[0].past).toBe(1);
  });

  it("totals bottles, readiness and closing stock", () => {
    const model = insightsModel(wines, "window", "bottles", false, YEAR);
    expect(model.bottles).toBe(19);
    expect(model.ready).toBe(10);
    expect(model.closing).toBe(5);
    expect(model.pastBottles).toBe(3);
    expect(model.pastValue).toBe(150);
    expect(model.start).toBe(YEAR - 3);
    expect(model.years[0]).toBe(YEAR - 3);
    expect(model.years.at(-1)).toBe(YEAR + 8);
    const cells = model.groups.map((g) => g.cells[model.years.indexOf(YEAR)]);
    expect(cells).toEqual([0, 5, 5, 0]);
    expect(model.peak).toBe(Math.max(...model.groups.flatMap((g) => g.cells)));
  });

  it("values stock at cost for collectors and at list price for venues", () => {
    expect(insightsModel(wines, "window", "value", true, YEAR).value).toBe(3 * 20 + 16 * 10);
    expect(insightsModel(wines, "window", "value", false, YEAR).value).toBe(3 * 50 + 16 * 30);
  });

  it("sorts region and grape groups by size with the right hints", () => {
    const regions = insightsModel(wines, "region", "bottles", false, YEAR);
    expect(regions.groups.map((g) => [g.key, g.bottles])).toEqual([["North", 13], ["South", 6]]);
    expect(regions.groups[1].hint).toBe("Otherland, Testland");
    const grapes = insightsModel(wines, "grape", "bottles", false, YEAR);
    expect(grapes.groups.map((g) => g.key)).toEqual(["Merlot", "Syrah"]);
    expect(grapes.groups[1].hint).toBe("2 wines");
  });

  it("keeps the sample cellar buckets stable from year to year", () => {
    const now = insightsModel(sampleCellar(YEAR), "window", "bottles", false, YEAR);
    const later = insightsModel(sampleCellar(YEAR + 5), "window", "bottles", false, YEAR + 5);
    expect(now.groups.map((g) => g.key)).toEqual(["past", "last", "open", "wait"]);
    expect(later.groups.map((g) => [g.key, g.bottles])).toEqual(now.groups.map((g) => [g.key, g.bottles]));
    expect(later.ready).toBe(now.ready);
    expect(later.years.length).toBe(now.years.length);
  });
});

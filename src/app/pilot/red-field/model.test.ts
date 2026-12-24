import { describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { LocatedBottle, StockLot, StockWorkspace } from "@/domains/custody/stock-read";
import { sampleCellar } from "../sample/sample-cellar";
import { liveCellar, wineAmount, wineTitle } from "./live-model";
import { openingOrder, stateAt, windowWords, yearRange } from "./model";

const wine = { ...sampleCellar(2026)[0], from: 2028, until: 2030 };

describe("drinking window", () => {
  it("changes state on the first and last year of the window", () => {
    expect([2027, 2028, 2030, 2031].map((year) => stateAt(wine, year))).toEqual(["young", "ready", "ready", "past"]);
    expect(windowWords({ ...wine, until: 2028 }, 2028).text).toBe("At its best in 2028.");
  });
  it("always lets the year control reach this year", () => {
    expect(yearRange(wine, 2020)).toEqual({ start: 2020, end: 2032 });
    expect(yearRange(wine, 2040)).toEqual({ start: 2026, end: 2040 });
  });
  it("puts ready wines first, then past, then young, and leaves out wines with no sealed bottle", () => {
    const make = (name: string, from: number, until: number, bottles = 1) => ({ ...wine, id: name, from, until, bottles });
    const order = openingOrder([make("young", 2030, 2031), make("past", 2019, 2020), make("later", 2020, 2030), make("soon", 2020, 2026), make("gone", 2020, 2026, 0)], 2026);
    expect(order.map((item) => item.id)).toEqual(["soon", "later", "past", "young"]);
  });
});

const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Grower", wineName: "Cuvée", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const located = (number: number, status: "sealed" | "open", place: string, label: string): LocatedBottle => ({
  bottle: { ...bottle, bottleId: id(number), status, remainingMl: status === "open" ? 400 : 750 }, custodyLocationId: place, locationLabel: label, identity });
const lot = (place: string, label: string, packageCount: number): StockLot => ({ lotId: bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId,
  custodyLocationId: place, locationLabel: label, packageCount, packageVolumeMl: 750, materializedCount: 0, identity });
const stock = (bottles: LocatedBottle[], lots: StockLot[]): StockWorkspace => ({ actorUserId: id(90), scope, context: { businessName: "Business", venueName: "Venue" }, bottles, lots,
  observation: { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" } });

describe("live cellar", () => {
  it("totals sealed and open bottles and orders places by how much they hold", () => {
    const view = liveCellar(stock([located(100, "open", id(30), "Bar")], [lot(id(30), "Bar", 2), lot(id(31), "Wall", 9), lot(id(32), "Empty", 0)]))!;
    expect(view).toMatchObject({ sealed: 11, open: 1, openMl: 400, unsettled: false });
    expect(view.places.map((place) => [place.label, place.count])).toEqual([["Wall", 9], ["Bar", 2]]);
    expect(wineAmount(view.places[1].wines[0])).toBe("2 sealed, 1 open");
  });
  it("keeps a place that holds only an open bottle, and never calls its unknown sealed count zero", () => {
    const view = liveCellar(stock([located(100, "open", id(30), "Bar")], []))!;
    expect(view.sealed).toBeNull();
    expect(view.places[0]).toMatchObject({ label: "Bar", count: null });
    expect(wineAmount(view.places[0].wines[0])).toBe("Sealed unknown, 1 open");
  });
  it("gives no number for stock whose reads disagree", () => {
    const view = liveCellar(stock([located(100, "sealed", id(30), "Bar"), located(101, "sealed", id(30), "Bar")], [lot(id(30), "Bar", 1)]))!;
    expect(view).toMatchObject({ sealed: null, unsettled: true });
    expect(view.places[0]).toMatchObject({ count: null, unsettled: true });
    expect(wineAmount(view.places[0].wines[0])).toBe("Changed while loading");
  });
  it("tells apart two places with one name", () => {
    const labels = liveCellar(stock([], [lot(id(30), "Bar", 2), lot(id(31), "Bar", 1)]))!.places.map((place) => place.label);
    expect(new Set(labels).size).toBe(2);
  });
  it("answers with nothing, not a crash, when one package is described as two wines", () => {
    const other = { ...lot(id(31), "Wall", 1), identity: { ...identity, wineName: "Another" } };
    expect(liveCellar(stock([], [lot(id(30), "Bar", 2), other]))).toBeNull();
  });
  it("reads every place in one pass, not once per place, and keeps each place's wines", () => {
    const lots = Array.from({ length: 12 }, (_, index) => lot(id(30 + index), `Rack ${String(index).padStart(2, "0")}`, index + 1));
    const data = stock([located(100, "open", id(31), "Rack 01")], lots);
    const stringify = vi.spyOn(JSON, "stringify");
    let view: ReturnType<typeof liveCellar>;
    let reads: number;
    try {
      view = liveCellar(data);
      reads = stringify.mock.calls.length;
    } finally { stringify.mockRestore(); }
    // Twelve places over twelve rows: a read per place would be well over a hundred.
    expect(reads).toBeLessThan(60);
    expect(view!.places.map((place) => [place.label, place.count, place.wines.length])).toEqual(
      lots.map((item, index) => [item.locationLabel, index + 1, 1]).reverse());
    expect(view!.sealed).toBe(78);
  });
  it("names the vintage only when it is known", () => {
    expect(wineTitle(identity)).toBe("Cuvée 2021");
    expect(wineTitle({ ...identity, vintageKind: "non_vintage", vintageYear: null } as Parameters<typeof wineTitle>[0])).toBe("Cuvée NV");
  });
});

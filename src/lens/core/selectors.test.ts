import { describe, expect, it } from "vitest";
import { BOTTLES, DELIVERY_ID, PLACES, WINES } from "./fixtures";
import { availability, countProgress, drinkSoon, findWine, openBottles, pickFor, sealedPackages, stockAt, venueWines, whereIs } from "./selectors";
import { confirmReceipt, initialState, recordPour, setCountEntry, undoLast } from "./store";

const state = initialState();

describe("selectors", () => {
  it("reads availability through summarizeAvailability", () => {
    expect(availability(state)!.length).toBeGreaterThan(0);
    expect(venueWines(state)!.find((wine) => wine.identity.wineId === WINES.pinot.wineId)!.sealedPackages).toBe(6);
  });
  it("lists open bottles and leaves out a bottle poured to 0 ml", () => {
    expect(openBottles(state).map(({ bottle }) => bottle.bottleId)).toContain(BOTTLES.chardonnay);
    const empty = recordPour(state, BOTTLES.chardonnay, 600, 2, 1).state;
    expect(openBottles(empty).map(({ bottle }) => bottle.bottleId)).not.toContain(BOTTLES.chardonnay);
  });
  it("does not count an empty bottle as open in availability, venue wines or whereIs", () => {
    const empty = recordPour(state, BOTTLES.pinot, 450, 1, 1).state;
    const bar = availability(empty)!.filter((row) => row.identity.wineId === WINES.pinot.wineId && row.custodyLocationId === PLACES.bar.id);
    expect(bar.reduce((sum, row) => sum + row.openBottles, 0)).toBe(0);
    expect(venueWines(empty)!.find((wine) => wine.identity.wineId === WINES.pinot.wineId)!.openBottles).toBe(0);
    expect(whereIs(empty, WINES.pinot.wineId)).toMatchObject({ open: 0, ml: 0 });
  });
  it("finds a wine without accents or case, inside a sentence", () => {
    expect(findWine(state, "Where is the Hillside Pinot Noir?")?.wineId).toBe(WINES.pinot.wineId);
    expect(findWine(state, "harbour rose")?.wineId).toBe(WINES.rose.wineId);
    expect(findWine(state, "COASTAL chardonnay 2022")?.wineId).toBe(WINES.chardonnay.wineId);
    expect(findWine(state, "something else")).toBeNull();
  });
  it("says where a wine is, with places, open ml and shelf slots", () => {
    const where = whereIs(state, WINES.pinot.wineId)!;
    expect(where.sealed).toBe(6);
    expect(where.open).toBe(1);
    expect(where.ml).toBe(450);
    expect(where.places.map((place) => place.label)).toEqual(["Bar", "Main cellar"]);
    expect(where.slots[0].label).toBe("Main cellar · Shelf A · A5");
    expect(whereIs(state, "unknown")).toBeNull();
  });
  it("counts progress on Main cellar · Shelf B", () => {
    expect(countProgress(state)).toMatchObject({ label: "Main cellar · Shelf B", counted: 0, total: 6, status: "open" });
    const slot = state.shelves.find((shelf) => shelf.shelfId === state.count.shelfId)!.slots[2].slotId;
    expect(countProgress(setCountEntry(state, slot, 1)).counted).toBe(1);
  });
  it("reads sealed packages, Unknown as null", () => {
    expect(sealedPackages(state, WINES.pinot.wineId)).toBe(6);
    expect(sealedPackages(state, WINES.pinot.wineId, PLACES.mainCellar.id)).toBe(6);
    expect(sealedPackages(confirmReceipt(state, DELIVERY_ID, 1).state, WINES.pinot.wineId)).toBe(18);
    expect(sealedPackages(state, WINES.cabernet.wineId)).toBe(0);
    expect(sealedPackages(state, "not-a-wine")).toBeNull();
  });
  it("orders drink-soon bottles by the closing year", () => {
    const soon = drinkSoon(state, 2026);
    expect(soon.map((bottle) => bottle.window.to)).toEqual([2025, 2026, 2026, 2027, 2027]);
  });
  it("picks by meal style, then by the soonest closing window", () => {
    const fish = pickFor(state, "Grilled fish", 2026)!;
    expect(fish.bottle.styles).toContain("crisp");
    expect(fish.alternative?.wineId).not.toBe(fish.bottle.wineId);
    expect(pickFor(state, "steak", 2026)!.bottle.wineId).toBe(WINES.syrah.wineId);
    expect(pickFor({ ...state, collector: { ...state.collector, bottles: [] } }, "steak")).toBeNull();
  });
});

describe("stockAt", () => {
  const localParts = (at: number) => { const d = new Date(at); return [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]; };
  const NOW = 1_800_000_000_000;
  it("reads 7:00 pm local on 2026-12-15 before any change", () => {
    expect(localParts(stockAt(initialState()))).toEqual([2026, 11, 15, 19, 0]);
  });
  it("follows the newest change while it stands", () => {
    const received = confirmReceipt(state, DELIVERY_ID, NOW).state;
    expect(stockAt(received)).toBe(NOW);
    const poured = recordPour(received, BOTTLES.chardonnay, 150, 2, NOW + 5_000).state;
    expect(stockAt(poured)).toBe(NOW + 5_000);
  });
  it("skips an undone change and falls back to the one before it", () => {
    const received = confirmReceipt(state, DELIVERY_ID, NOW).state;
    const poured = recordPour(received, BOTTLES.chardonnay, 150, 2, NOW + 5_000).state;
    expect(stockAt(undoLast(poured, NOW + 6_000))).toBe(NOW);
    expect(localParts(stockAt(undoLast(received, NOW + 1_000)))).toEqual([2026, 11, 15, 19, 0]);
  });
});

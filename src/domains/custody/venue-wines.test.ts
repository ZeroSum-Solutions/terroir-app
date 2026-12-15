import { describe, expect, it } from "vitest";
import { summarizeAvailability, type AvailabilityRow } from "./availability";
import { bottle, id, scope } from "./fixtures.test-helper";
import type { LocatedBottle, StockIdentity, StockLot, StockWorkspace } from "./stock-read";
import { filterVenueWines, sortVenueWines, summarizeVenueWines, venuePlaces, venueWineTotals, type VenueWine } from "./venue-wines";

const identity: StockIdentity = { wineId: bottle.wineId, packageId: id(16), producerName: "Maison Ébène", wineName: "Cuvée Lumière",
  vintageKind: "year", vintageYear: 2019, volumeMl: 750 };
const observation = { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" as const };
const cellar = id(30), bar = id(31);
const label = (place: string) => place === cellar ? "Cellar" : place === bar ? "Bar" : "Shelf";
const located = (number: number, status: "sealed" | "open" | "closed", place = cellar, remainingMl = status === "open" ? 400 : status === "sealed" ? 750 : 0,
  lotId = bottle.lotId, wine = identity): LocatedBottle => ({ bottle: { ...bottle, bottleId: id(number), status, remainingMl, lotId, wineId: wine.wineId },
  custodyLocationId: place, locationLabel: label(place), identity: wine });
const lot = (place = cellar, packageCount = 3, lotId = bottle.lotId, wine = identity): StockLot => ({ lotId, tenantId: scope.tenantId, venueId: scope.venueId,
  custodyLocationId: place, locationLabel: label(place), packageCount, packageVolumeMl: wine.volumeMl, materializedCount: 9, identity: wine });
const workspace = (bottles: LocatedBottle[] = [], lots: StockLot[] = []): StockWorkspace => ({ actorUserId: id(90), scope,
  context: { businessName: "Business", venueName: "Venue" }, bottles, lots, observation });
const wines = (bottles: LocatedBottle[] = [], lots: StockLot[] = [], placeId?: string) => summarizeVenueWines(summarizeAvailability(workspace(bottles, lots)), placeId);
const row = (patch: Partial<AvailabilityRow>): AvailabilityRow => ({ key: `${patch.packageId ?? id(16)}:${patch.custodyLocationId ?? cellar}`,
  packageId: id(16), custodyLocationId: cellar, locationLabel: "Cellar", identity, sealedPackages: 1, preparedSealed: 0, unmaterializedPackages: 1,
  openBottles: 0, remainingOpenMl: 0, conflicting: false, ...patch });
const wine = (packageId: string, patch: Partial<StockIdentity>, onHand: number | null): VenueWine => ({ packageId, identity: { ...identity, packageId, ...patch },
  places: [{ custodyLocationId: cellar, label: "Cellar" }], sealedPackages: onHand, preparedSealed: 0, unpreparedPackages: onHand,
  openBottles: 0, remainingOpenMl: 0, conflicting: false, onHand });

describe("venue wine roll-up", () => {
  it("rolls one wine in two places up to one row with both places sorted by label", () => {
    const result = wines([located(100, "open", bar, 300)], [lot(cellar, 3), lot(bar, 2)]);
    expect(result).toEqual([expect.objectContaining({ packageId: id(16), sealedPackages: 5, unpreparedPackages: 5, preparedSealed: 0,
      openBottles: 1, remainingOpenMl: 300, conflicting: false, onHand: 6,
      places: [{ custodyLocationId: bar, label: "Bar" }, { custodyLocationId: cellar, label: "Cellar" }] })]);
  });
  it("adds a lot split over two places once per place and narrows to one place on request", () => {
    const bottles = [located(100, "sealed", cellar), located(101, "sealed", bar)];
    const lots = [lot(cellar, 4), lot(bar, 2)];
    expect(wines(bottles, lots)[0]).toMatchObject({ sealedPackages: 6, preparedSealed: 2, unpreparedPackages: 4, onHand: 6 });
    expect(wines(bottles, lots, bar)).toEqual([expect.objectContaining({ sealedPackages: 2, preparedSealed: 1, unpreparedPackages: 1, onHand: 2,
      places: [{ custodyLocationId: bar, label: "Bar" }] })]);
    expect(wines(bottles, lots, id(77))).toEqual([]);
  });
  it("keeps a missing sealed balance unknown, never zero", () => {
    const result = wines([located(100, "open", bar)], [lot(cellar, 3)]);
    expect(result[0]).toMatchObject({ sealedPackages: null, unpreparedPackages: null, openBottles: 1, onHand: null, conflicting: false });
    expect(wines([located(100, "open", bar)], [], bar)[0]).toMatchObject({ sealedPackages: null, onHand: null });
  });
  it("makes the wine row conflicting with unknown sealed totals when any place conflicts", () => {
    // A prepared sealed bottle with no lot balance at its place is a read that changed midway.
    const result = wines([located(100, "sealed", bar)], [lot(cellar, 3)]);
    expect(result[0]).toMatchObject({ conflicting: true, sealedPackages: null, unpreparedPackages: null, onHand: null });
  });
  it("adds nothing for closed bottles and counts a prepared sealed bottle once", () => {
    expect(wines([located(100, "closed")])).toEqual([]);
    expect(wines([located(100, "closed"), located(101, "sealed")], [lot(cellar, 2)])[0]).toMatchObject({ sealedPackages: 2, preparedSealed: 1,
      unpreparedPackages: 1, openBottles: 0, onHand: 2 });
  });
  it("leaves out known zero stock and keeps unknown quantities", () => {
    expect(wines([], [lot(cellar, 0)])).toEqual([]);
    expect(summarizeVenueWines([row({ sealedPackages: null, unmaterializedPackages: null })])).toHaveLength(1);
  });
  it("does not list a place that holds a known zero of the wine", () => {
    const rows = summarizeAvailability(workspace([], [lot(cellar, 5), lot(bar, 0)]));
    const result = summarizeVenueWines(rows);
    expect(result[0]).toMatchObject({ sealedPackages: 5, places: [{ custodyLocationId: cellar, label: "Cellar" }] });
    expect(filterVenueWines(result, "bar")).toEqual([]);
    expect(summarizeVenueWines(rows, bar)).toEqual([]);
    expect(venuePlaces(rows).map((place) => place.id)).toEqual([cellar]);
    expect(venuePlaces([row({ sealedPackages: null }), row({ custodyLocationId: bar, locationLabel: "Bar", sealedPackages: 0, conflicting: true })]).map((place) => place.id)).toEqual([bar, cellar]);
  });
  it("refuses to merge one package described as two different wines", () => {
    const twoNames = workspace([], [lot(cellar, 3), lot(bar, 2, id(23), { ...identity, wineName: "Other" })]);
    expect(() => summarizeVenueWines(summarizeAvailability(twoNames))).toThrow("venue_wine_identity_conflict");
    expect(() => summarizeVenueWines([row({}), row({ custodyLocationId: bar, identity: { ...identity, wineName: "Other" } })])).toThrow("venue_wine_identity_conflict");
  });
  it("does not change its input rows", () => {
    const input = summarizeAvailability(workspace([located(100, "open", bar)], [lot(cellar, 3)]));
    const original = structuredClone(input);
    summarizeVenueWines(input, bar);
    expect(input).toEqual(original);
  });
});

describe("venue place options", () => {
  it("keeps two places with the same label as two options and tells them apart", () => {
    const options = venuePlaces([row({ custodyLocationId: id(41), locationLabel: "Rack" }), row({ custodyLocationId: id(40), locationLabel: "Rack" }),
      row({ custodyLocationId: id(42), locationLabel: "Bar" }), row({ packageId: id(17), custodyLocationId: id(42), locationLabel: "Bar" })]);
    expect(options).toEqual([{ id: id(42), label: "Bar", text: "Bar" }, { id: id(40), label: "Rack", text: `Rack · …${id(40).slice(-6)}` },
      { id: id(41), label: "Rack", text: `Rack · …${id(41).slice(-6)}` }]);
  });
  it("shows the whole ID when two places share a label and the last six ID characters", () => {
    const first = "aaaaaaaa-0000-0000-0000-00000000001e", second = "bbbbbbbb-0000-0000-0000-00000000001e";
    const options = venuePlaces([row({ custodyLocationId: first, locationLabel: "Rack" }), row({ custodyLocationId: second, locationLabel: "Rack" })]);
    expect(options.map((place) => place.text)).toEqual([`Rack · ${first}`, `Rack · ${second}`]);
  });
});

describe("venue wine filter, sort and totals", () => {
  const list = [wine(id(1), { producerName: "Domaine Ãlpha", wineName: "Rosé Clair", vintageYear: 2018 }, 4),
    wine(id(2), { producerName: "Beta Estate", wineName: "Brut", vintageKind: "non_vintage", vintageYear: null, volumeMl: 1500 }, null),
    wine(id(3), { producerName: "Gamma Hill", wineName: "Syrah", vintageYear: 2021 }, 9),
    wine(id(4), { producerName: "Delta Field", wineName: "Blend", vintageKind: "unknown", vintageYear: null }, 1)];
  const ids = (result: VenueWine[]) => result.map((item) => item.packageId);
  it("folds case and accents and requires every term to match a field", () => {
    expect(ids(filterVenueWines(list, "ALPHA rose"))).toEqual([id(1)]);
    expect(ids(filterVenueWines(list, "nv 1500"))).toEqual([id(2)]);
    expect(ids(filterVenueWines(list, "2021 750 ml cellar"))).toEqual([id(3)]);
    expect(ids(filterVenueWines(list, "alpha syrah"))).toEqual([]);
    expect(ids(filterVenueWines(list, "   "))).toEqual(ids(list));
    expect(ids(filterVenueWines(list, "unknown"))).toEqual([id(4)]);
  });
  it("sorts by name, by quantity with unknown last, and by vintage with non-vintage and unknown last", () => {
    const input = [...list];
    expect(ids(sortVenueWines(list, "name"))).toEqual([id(2), id(4), id(1), id(3)]);
    expect(ids(sortVenueWines(list, "quantity"))).toEqual([id(3), id(1), id(4), id(2)]);
    expect(ids(sortVenueWines(list, "vintage"))).toEqual([id(3), id(1), id(2), id(4)]);
    expect(sortVenueWines(list, "name")).not.toBe(list);
    expect(list).toEqual(input);
  });
  it("orders the same wine by vintage and then package within a name sort", () => {
    const same = [wine(id(9), { vintageKind: "non_vintage", vintageYear: null }, 1), wine(id(8), { vintageYear: 2020 }, 1),
      wine(id(7), { vintageYear: 2015 }, 1), wine(id(6), { vintageYear: 2015 }, 1)];
    expect(ids(sortVenueWines(same, "name"))).toEqual([id(6), id(7), id(8), id(9)]);
  });
  it("totals the rows and keeps the sealed total unknown when one row is unknown", () => {
    const known = [list[0], list[2]].map((item) => ({ ...item, openBottles: 1, remainingOpenMl: 250 }));
    expect(venueWineTotals(known)).toEqual({ wines: 2, sealedPackages: 13, openBottles: 2, remainingOpenMl: 500 });
    expect(venueWineTotals(list)).toEqual({ wines: 4, sealedPackages: null, openBottles: 0, remainingOpenMl: 0 });
    expect(venueWineTotals([])).toEqual({ wines: 0, sealedPackages: 0, openBottles: 0, remainingOpenMl: 0 });
  });
});

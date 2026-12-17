import { describe, expect, it } from "vitest";
import { summarizeAvailability, type AvailabilityRow } from "./availability";
import { bottle, id, scope } from "./fixtures.test-helper";
import type { LocatedBottle, StockIdentity, StockLot, StockWorkspace } from "./stock-read";
import { buildVenueWineDetail } from "./venue-wine-detail";

const identity: StockIdentity = { wineId: bottle.wineId, packageId: id(16), producerName: "Sample Estate", wineName: "Test Rouge",
  vintageKind: "year", vintageYear: 2019, volumeMl: 750 };
const other: StockIdentity = { wineId: id(20), packageId: id(21), producerName: "Example Cellars", wineName: "Demo Blanc",
  vintageKind: "non_vintage", vintageYear: null, volumeMl: 750 };
const observation = { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" as const };
const cellar = id(30), bar = id(31);
const label = (place: string) => place === cellar ? "Cellar" : place === bar ? "Bar" : "Shelf";
const located = (number: number, status: "sealed" | "open" | "closed", place = cellar, remainingMl = status === "open" ? 400 : status === "sealed" ? 750 : 0,
  wine = identity, lotId = bottle.lotId): LocatedBottle => ({ bottle: { ...bottle, bottleId: id(number), lotId, status, remainingMl, wineId: wine.wineId },
  custodyLocationId: place, locationLabel: label(place), identity: wine });
// materializedCount is deliberately misleading: the detail must never count from it.
const lot = (place = cellar, packageCount = 3, lotId = bottle.lotId, wine = identity): StockLot => ({ lotId, tenantId: scope.tenantId, venueId: scope.venueId,
  custodyLocationId: place, locationLabel: label(place), packageCount, packageVolumeMl: wine.volumeMl, materializedCount: 9, identity: wine });
const workspace = (bottles: LocatedBottle[], lots: StockLot[]): StockWorkspace => ({ actorUserId: id(90), scope,
  context: { businessName: "Business", venueName: "Venue" }, bottles, lots, observation });
const detail = (bottles: LocatedBottle[], lots: StockLot[], placeId?: string, packageId = identity.packageId) =>
  buildVenueWineDetail(summarizeAvailability(workspace(bottles, lots)), bottles, packageId, placeId);

describe("venue wine detail", () => {
  it("breaks one wine down by place, sorted by label, with prepared bottle IDs", () => {
    const bottles = [located(100, "open", bar, 300), located(101, "sealed", cellar), located(102, "sealed", bar)];
    const lots = [lot(cellar, 4), lot(bar, 2), lot(cellar, 6, id(22), other)];
    const result = detail(bottles, lots)!;
    expect(result.packageId).toBe(identity.packageId); expect(result.identity).toEqual(identity);
    expect(result.places.map((place) => place.label)).toEqual(["Bar", "Cellar"]);
    expect(result.places[0]).toMatchObject({ custodyLocationId: bar, sealedPackages: 2, unpreparedPackages: 1, preparedSealed: 1,
      openBottles: 1, remainingOpenMl: 300, conflicting: false });
    expect(result.places[0].bottles).toEqual([
      { bottleId: id(100), lotId: bottle.lotId, status: "open", remainingMl: 300, capturedCapacityMl: 750, stateVersion: 3 },
      { bottleId: id(102), lotId: bottle.lotId, status: "sealed", remainingMl: 750, capturedCapacityMl: 750, stateVersion: 3 },
    ]);
    expect(result.places[1]).toMatchObject({ custodyLocationId: cellar, sealedPackages: 4, unpreparedPackages: 3, preparedSealed: 1, openBottles: 0 });
    expect(result.places[1].bottles.map((item) => item.bottleId)).toEqual([id(101)]);
  });
  it("narrows to one place and returns null for a place or package with no rows", () => {
    const bottles = [located(100, "open", bar, 300), located(101, "sealed", cellar)];
    const lots = [lot(cellar, 4), lot(bar, 2)];
    const result = detail(bottles, lots, bar)!;
    expect(result.places).toHaveLength(1);
    expect(result.places[0]).toMatchObject({ custodyLocationId: bar, sealedPackages: 2, openBottles: 1 });
    expect(result.places[0].bottles.map((item) => item.bottleId)).toEqual([id(100)]);
    expect(detail(bottles, lots, "")!.places).toHaveLength(2);
    expect(detail(bottles, lots, id(77))).toBeNull();
    expect(detail(bottles, lots, undefined, id(99))).toBeNull();
    expect(buildVenueWineDetail([], [], identity.packageId)).toBeNull();
  });
  it("keeps an unknown sealed balance null, never zero", () => {
    const result = detail([located(100, "open", bar, 250)], [lot(cellar, 3)])!;
    expect(result.places.find((place) => place.custodyLocationId === bar)).toMatchObject({ sealedPackages: null, unpreparedPackages: null,
      openBottles: 1, remainingOpenMl: 250, conflicting: false });
  });
  it("keeps a conflicting row conflicting with null sealed and unprepared counts and no bottle quantities", () => {
    // A prepared sealed bottle with no lot balance at its place is a read that changed midway.
    const result = detail([located(100, "sealed", bar)], [lot(cellar, 3)])!;
    expect(result.places.find((place) => place.custodyLocationId === bar)).toMatchObject({
      conflicting: true, sealedPackages: null, unpreparedPackages: null, openBottles: 0, remainingOpenMl: 0, bottles: [],
    });
    const row: AvailabilityRow = { key: `${identity.packageId}:${cellar}`, packageId: identity.packageId, custodyLocationId: cellar, locationLabel: "Cellar",
      identity, sealedPackages: 5, preparedSealed: 1, unmaterializedPackages: 4, openBottles: 1, remainingOpenMl: 300, conflicting: true };
    expect(buildVenueWineDetail([row], [located(100, "open", cellar, 300)], identity.packageId)!.places[0]).toMatchObject({
      conflicting: true, sealedPackages: null, unpreparedPackages: null, openBottles: 0, remainingOpenMl: 0, bottles: [],
    });
  });
  it("excludes known-zero places without open bottles just like the venue wine roll-up", () => {
    const result = detail([], [lot(cellar, 3), lot(bar, 0)])!;
    expect(result.places.map((place) => place.custodyLocationId)).toEqual([cellar]);
  });
  it("leaves out closed bottles and bottles of other wines", () => {
    const bottles = [located(100, "closed"), located(101, "sealed"), located(102, "sealed", cellar, 750, other, id(22))];
    const result = detail(bottles, [lot(cellar, 2), lot(cellar, 2, id(22), other)])!;
    expect(result.places[0].bottles.map((item) => item.bottleId)).toEqual([id(101)]);
    expect(detail([located(100, "closed")], [lot(cellar, 2)])!.places[0].bottles).toEqual([]);
  });
  it("lists open bottles before sealed ones, each by bottle ID, without changing its input", () => {
    const bottles = [located(105, "sealed"), located(103, "open"), located(104, "sealed"), located(102, "open")];
    const rows = summarizeAvailability(workspace(bottles, [lot(cellar, 5)]));
    const original = structuredClone({ rows, bottles });
    const result = buildVenueWineDetail(rows, bottles, identity.packageId)!;
    expect(result.places[0].bottles.map((item) => [item.status, item.bottleId])).toEqual([
      ["open", id(102)], ["open", id(103)], ["sealed", id(104)], ["sealed", id(105)]]);
    expect({ rows, bottles }).toEqual(original);
  });
});

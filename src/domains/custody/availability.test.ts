import { describe, expect, it } from "vitest";
import { availabilityFreshness, summarizeAvailability } from "./availability";
import { bottle, id, scope } from "./fixtures.test-helper";
import type { LocatedBottle, StockLot, StockWorkspace } from "./stock-read";

const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Grower", wineName: "Cuvée", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const observation = { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" as const };
const located = (number: number, status: "sealed" | "open" | "closed", location = id(30), remainingMl = status === "sealed" ? 750 : status === "closed" ? 0 : 400): LocatedBottle => ({
  bottle: { ...bottle, bottleId: id(number), status, remainingMl }, custodyLocationId: location, locationLabel: "Same bin name", identity });
const lot = (location = id(30), packageCount = 5): StockLot => ({ lotId: bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId,
  custodyLocationId: location, locationLabel: "Same bin name", packageCount, packageVolumeMl: 750, materializedCount: 9, identity });
const workspace = (bottles: LocatedBottle[] = [], lots: StockLot[] = []): StockWorkspace => ({ actorUserId: id(90), scope,
  context: { businessName: "Business", venueName: "Venue" }, bottles, lots, observation });

describe("observed package/location availability", () => {
  it("counts sealed balances once, separately from prepared IDs and open ml, ignoring whole-lot materialization", () => {
    const input = workspace([located(100, "sealed"), located(101, "sealed"), located(102, "open"), located(103, "closed")], [lot()]);
    const original = structuredClone(input);
    expect(summarizeAvailability(input)).toEqual([expect.objectContaining({ packageId: id(16), custodyLocationId: id(30),
      sealedPackages: 5, preparedSealed: 2, unmaterializedPackages: 3, openBottles: 1, remainingOpenMl: 400, conflicting: false })]);
    expect(input).toEqual(original);
  });
  it("keeps same-name locations separate and does not subtract repeated materializedCount at each place", () => {
    const rows = summarizeAvailability(workspace([located(100, "sealed"), located(101, "open", id(31), 125)], [lot(id(30), 2), lot(id(31), 4)]));
    expect(rows.map(r => [r.custodyLocationId, r.sealedPackages, r.unmaterializedPackages, r.openBottles, r.remainingOpenMl])).toEqual([
      [id(30), 2, 1, 0, 0], [id(31), 4, 4, 1, 125],
    ]);
  });
  it("adds distinct lots in the same package/place while respecting each lot's sealed IDs", () => {
    const another = { ...lot(), lotId: id(80), packageCount: 3 };
    const rows = summarizeAvailability(workspace([located(100, "sealed"), { ...located(101, "sealed"), bottle: { ...located(101, "sealed").bottle, lotId: id(80) } }], [lot(), another]));
    expect(rows[0]).toMatchObject({ sealedPackages: 8, preparedSealed: 2, unmaterializedPackages: 6 });
  });
  it("shows unknown for absent sealed balances and excludes closed-only records from availability", () => {
    expect(summarizeAvailability(workspace([located(100, "closed")]))).toEqual([]);
    expect(summarizeAvailability(workspace([located(101, "open")]))[0]).toMatchObject({ sealedPackages: null, unmaterializedPackages: null, openBottles: 1 });
    expect(summarizeAvailability(workspace())).toEqual([]);
    // A zero is allowed only when the input explicitly supplies that scoped balance.
    expect(summarizeAvailability(workspace([], [lot(id(30), 0)]))[0]).toMatchObject({ sealedPackages: 0, preparedSealed: 0, unmaterializedPackages: 0, openBottles: 0 });
  });
  it("refuses to invent a remainder when separate queries observed a move/open or inconsistent identities", () => {
    expect(summarizeAvailability(workspace([located(100, "sealed")]))[0]).toMatchObject({ conflicting: true, unmaterializedPackages: null });
    expect(summarizeAvailability(workspace([located(100, "sealed"), located(101, "sealed")], [lot(id(30), 1)]))[0]).toMatchObject({ conflicting: true, unmaterializedPackages: null });
    const wrongPackage = { ...located(100, "sealed"), identity: { ...identity, packageId: id(88) } };
    expect(summarizeAvailability(workspace([wrongPackage], [lot()])).every(row => row.conflicting)).toBe(true);
    expect(() => summarizeAvailability(workspace([located(100, "sealed"), located(100, "sealed")], [lot()]))).toThrow();
    expect(() => summarizeAvailability(workspace([{ ...located(100, "open"), bottle: { ...bottle, venueId: id(99) } }]))).toThrow();
  });
  it("reflects opening, pouring, wasting, undo, count and close as new observations without applying effects", () => {
    const sealed = located(100, "sealed");
    const opening = located(100, "open", id(30), 750);
    const read = (target: LocatedBottle, balance: number) => summarizeAvailability(workspace([target], [lot(id(30), balance)]))[0];
    expect(read(sealed, 2)).toMatchObject({ sealedPackages: 2, preparedSealed: 1, openBottles: 0 });
    expect(read(opening, 1)).toMatchObject({ sealedPackages: 1, preparedSealed: 0, unmaterializedPackages: 1, openBottles: 1, remainingOpenMl: 750 });
    for (const remaining of [625, 600, 625, 500, 0]) expect(read(located(100, "open", id(30), remaining), 1).remainingOpenMl).toBe(remaining);
    expect(read(located(100, "closed"), 1)).toMatchObject({ sealedPackages: 1, openBottles: 0, remainingOpenMl: 0 });
  });
  it("returns deterministic package/place identities regardless of input order", () => {
    const a = located(100, "open"); const b = located(101, "open", id(31));
    expect(summarizeAvailability(workspace([b, a], [lot(id(31)), lot()]))).toEqual(summarizeAvailability(workspace([a, b], [lot(), lot(id(31))])));
  });
});
describe("observation window freshness", () => {
  it("distinguishes missing time, current, refreshing, stale network, elapsed read window and clock rollback", () => {
    const now = Date.parse(observation.completedAt);
    expect(availabilityFreshness(undefined, now)).toBe("unavailable");
    expect(availabilityFreshness(observation, now)).toBe("current");
    expect(availabilityFreshness(observation, now, "refreshing")).toBe("refreshing");
    expect(availabilityFreshness(observation, now, "stale")).toBe("stale");
    expect(availabilityFreshness(observation, Date.parse(observation.startedAt) + 60_000)).toBe("stale");
    expect(availabilityFreshness(observation, now - 6000)).toBe("stale");
  });
});

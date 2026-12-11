import { describe, expect, it } from "vitest";
import { bottle, id, scope } from "./fixtures.test-helper";
import { stockWorkspaceSchema } from "./stock-read";
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const lot = { lotId: id(30), tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(31), locationLabel: "A", packageCount: 6, packageVolumeMl: 750, materializedCount: 1, identity };
const workspace = { actorUserId: id(90), scope, context: { businessName: "Business", venueName: "Venue" }, bottles: [], lots: [lot] };
describe("scoped stock location identities", () => {
  it("accepts the same lot with independent balances at distinct locations", () => {
    const value = { ...workspace, lots: [lot, { ...lot, custodyLocationId: id(32), packageCount: 4 }] };
    expect(stockWorkspaceSchema.parse(value).lots.map(row => row.packageCount)).toEqual([6, 4]);
  });
  it("rejects duplicate pairs and foreign scope while allowing distinct locations", () => {
    expect(stockWorkspaceSchema.safeParse({ ...workspace, lots: [lot, { ...lot, packageCount: 4 }] }).success).toBe(false);
    expect(stockWorkspaceSchema.safeParse({ ...workspace, lots: [lot, { ...lot, custodyLocationId: id(32), tenantId: id(99) }] }).success).toBe(false);
  });
});

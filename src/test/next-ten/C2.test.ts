import { describe, expect, it } from "vitest";
import { summarizeAvailability } from "@/domains/custody/availability";
import { parseStockWorkspace } from "@/domains/custody/stock-read";
import { projectPhysicalStockRow, projectPhysicalLot } from "@/adapters/pilot/physical-stock";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";

describe("C2 source acceptance: canonical read to observed availability", () => {
  it("uses the actual narrow adapter and aggregation without double-counting a prepared sealed bottle", () => {
    const sourceIdentity = { wine_id: bottle.wineId, package_id: id(16), producer_name: "Grower", wine_name: "Wine",
      vintage_kind: "year", vintage_year: 2021, volume_ml: 750, private_cost: 999 };
    const projectedBottle = projectPhysicalStockRow({ bottle_id: id(100), owner_tenant_id: scope.tenantId, venue_id: scope.venueId,
      lot_id: bottle.lotId, wine_id: bottle.wineId, package_id: id(16), captured_capacity_ml: 750, remaining_ml: 750,
      state_version: 0, status: "sealed", custody_location_id: id(30), location_label: "Bin", identity_snapshot: sourceIdentity }, scope);
    const projectedLot = projectPhysicalLot({ lot_id: bottle.lotId, owner_tenant_id: scope.tenantId, venue_id: scope.venueId,
      package_count: 4, package_volume_ml: 750, materialized_count: 9, custody_location_id: id(30), location_label: "Bin", identity_snapshot: sourceIdentity }, scope);
    const input = parseStockWorkspace({ actorUserId: id(90), scope, context: { businessName: "Business", venueName: "Venue" },
      bottles: [projectedBottle], lots: [projectedLot], observation: { startedAt: "2026-10-14T12:00:00.000Z", completedAt: "2026-10-14T12:00:02.000Z", consistency: "multiquery" } });
    const result = summarizeAvailability(input);
    expect(result[0]).toMatchObject({ sealedPackages: 4, preparedSealed: 1, unmaterializedPackages: 3, openBottles: 0, remainingOpenMl: 0 });
    expect(JSON.stringify(result)).not.toMatch(/private_cost|999/);
    expect(() => parseStockWorkspace({ ...input, observation: { ...input.observation, consistency: "atomic" } })).toThrow();
    expect(() => parseStockWorkspace({ ...input, observation: { ...input.observation, completedAt: "2026-10-14T11:00:00.000Z" } })).toThrow();
  });
});

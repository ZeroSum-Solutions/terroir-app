import { id, scope, bottle } from "./fixtures.test-helper";
import type { StockWorkspace, LocatedBottle, StockLot } from "./stock-read";
import type { ExportPlace } from "./inventory-export";
export { id, scope };
export const exportIdentity = { wineId: bottle.wineId, packageId: id(15), producerName: "Grower", wineName: "Same wine",
  vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
export const exportPlaces: ExportPlace[] = [{ id: id(20), tenantId: scope.tenantId, venueId: scope.venueId, parentId: null, kind: "venue", name: "Venue" },
  { id: id(21), tenantId: scope.tenantId, venueId: scope.venueId, parentId: id(20), kind: "room", name: "Same place" },
  { id: id(22), tenantId: scope.tenantId, venueId: scope.venueId, parentId: id(20), kind: "room", name: "Same place" }];
export function exportLot(locationId = id(21), count = 3, lotId = bottle.lotId): StockLot { return { lotId, tenantId: scope.tenantId, venueId: scope.venueId,
  custodyLocationId: locationId, locationLabel: "Same place", packageCount: count, packageVolumeMl: 750, materializedCount: 999, identity: exportIdentity }; }
export function exportBottle(number: number, status: "sealed" | "open" | "closed" = "sealed", locationId = id(21)): LocatedBottle {
  return { bottle: { ...bottle, bottleId: id(number), status, remainingMl: status === "sealed" ? 750 : status === "open" ? 400 : 0 },
    custodyLocationId: locationId, locationLabel: "Same place", identity: exportIdentity };
}
export function exportWorkspace(): StockWorkspace { return { actorUserId: id(90), scope, context: { businessName: "Business", venueName: "Venue" },
  observation: { startedAt: "2026-10-15T06:00:00.000Z", completedAt: "2026-10-15T06:00:03.000Z", consistency: "multiquery" },
  lots: [exportLot(), exportLot(id(22), 1)], bottles: [exportBottle(6), exportBottle(7, "open"), exportBottle(8, "sealed", id(22)), exportBottle(9, "closed")] }; }
export function rawIdentity() { return { wine_id: exportIdentity.wineId, package_id: exportIdentity.packageId, producer_name: exportIdentity.producerName,
  wine_name: exportIdentity.wineName, vintage_kind: exportIdentity.vintageKind, vintage_year: exportIdentity.vintageYear, volume_ml: exportIdentity.volumeMl }; }
export function rawBottle(row = exportBottle(6)) { return { bottle_id: row.bottle.bottleId, owner_tenant_id: scope.tenantId, venue_id: scope.venueId,
  lot_id: row.bottle.lotId, wine_id: row.identity.wineId, package_id: row.identity.packageId, captured_capacity_ml: row.bottle.capturedCapacityMl,
  remaining_ml: row.bottle.remainingMl, state_version: row.bottle.stateVersion, status: row.bottle.status, custody_location_id: row.custodyLocationId,
  location_label: row.locationLabel, identity_snapshot: { ...rawIdentity(), private_cost: "SECRET_COST" }, unit_cost: "SECRET_COST", photo_url: "SECRET_MEDIA" }; }
export function rawBalance(row = exportLot()) { return { owner_tenant_id: scope.tenantId, lot_id: row.lotId, account_id: row.custodyLocationId, unit_kind: "package", quantity: row.packageCount, posting_version: 1,
  account: { id: row.custodyLocationId, owner_tenant_id: scope.tenantId, custody_location_id: row.custodyLocationId, kind: "available_sealed", unit_kind: "package", active: true,
    location: { id: row.custodyLocationId, tenant_id: scope.tenantId, venue_id: scope.venueId, name: row.locationLabel, active: true } },
  lot: { id: row.lotId, owner_tenant_id: scope.tenantId, package_id: row.identity.packageId, package_volume_ml: 750,
    disposition: { id: id(700), owner_tenant_id: scope.tenantId, receipt_line_id: id(701), line: { id: id(701), owner_tenant_id: scope.tenantId,
      venue_id: scope.venueId, received_package_id: row.identity.packageId, package_volume_ml: 750, identity_snapshot: rawIdentity(), receipt_id: id(702),
      receipt: { id: id(702), owner_tenant_id: scope.tenantId, venue_id: scope.venueId } } } } }; }
export const rawPlace = (p: ExportPlace) => ({ id: p.id, tenant_id: p.tenantId, venue_id: p.venueId, parent_location_id: p.parentId, kind: p.kind, name: p.name, active: true });

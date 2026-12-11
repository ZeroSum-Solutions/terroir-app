import {placeNameLength} from "./place-name";
import { z } from "zod";
import { custodyId } from "./contract";
import { stockWorkspaceSchema, type StockIdentity, type StockWorkspace } from "./stock-read";
import { csvCell } from "@/domains/pilot/csv";

export const INVENTORY_EXPORT_NOTICE = "Multiquery observation; records may change during export. Not an atomic snapshot or backup.";
export const MAX_INVENTORY_CSV_BYTES = 16 * 1024 * 1024;
export const exportPlaceSchema = z.strictObject({ id: custodyId, tenantId: custodyId, venueId: custodyId,
  parentId: custodyId.nullable(), kind: z.enum(["venue", "room", "bin"]), name: placeNameLength });
export type ExportPlace = z.infer<typeof exportPlaceSchema>;
export type InventoryRow = { kind: "sealed_remainder" | "physical_bottle"; status: "unmaterialized_sealed" | "sealed" | "open";
  lotId: string; locationId: string; locationLabel: string; pathIds: string[]; path: string; identity: StockIdentity;
  bottleId: string | null; stateVersion: number | null; sealedPackages: number; openBottles: number; openMl: number };
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const key = (lot: string, place: string) => `${lot}:${place}`;
function paths(places: ExportPlace[], data: StockWorkspace) {
  if (places.length > 10000 || new Set(places.map(p => p.id)).size !== places.length
    || places.some(p => p.tenantId !== data.scope.tenantId || p.venueId !== data.scope.venueId)) throw new Error("inventory_places_invalid");
  const index = new Map(places.map(p => [p.id, p])), cache = new Map<string, ExportPlace[]>();
  return (id: string): ExportPlace[] => {
    const known = cache.get(id); if (known) return known;
    const chain: ExportPlace[] = [], seen = new Set<string>(); let next: string | null = id;
    while (next !== null) {
      const place = index.get(next);
      if (!place || seen.has(next) || chain.length >= 64) throw new Error("inventory_place_path_unavailable");
      seen.add(next); chain.unshift(place); next = place.parentId;
    }
    if (chain[0]?.kind !== "venue" || chain.slice(1).some(p => p.kind === "venue")) throw new Error("inventory_place_path_invalid");
    cache.set(id, chain); return chain;
  };
}
/** Exact lot/place ledger count includes sealed physical IDs. The remainder is net of those IDs ONCE. */
export function inventoryRows(value: unknown, placeValues: unknown): { data: StockWorkspace; rows: InventoryRow[] } {
  const data = stockWorkspaceSchema.parse(value);
  if (!data.observation) throw new Error("inventory_observation_missing");
  const places = z.array(exportPlaceSchema).max(10000).parse(placeValues), path = paths(places, data);
  const lots = new Map(data.lots.map(l => [key(l.lotId, l.custodyLocationId), l]));
  const lotIdentities = new Map<string, string>(), sealed = new Map<string, number>();
  for (const lot of data.lots) {
    const identity = JSON.stringify(lot.identity), previous = lotIdentities.get(lot.lotId);
    if (previous && previous !== identity) throw new Error("inventory_lot_identity_conflict");
    lotIdentities.set(lot.lotId, identity);
  }
  const rows: InventoryRow[] = [];
  function located(locationId: string, label: string) {
    const chain = path(locationId);
    if (chain.at(-1)?.name !== label) throw new Error("inventory_location_changed_during_read");
    return { locationId, locationLabel: label, pathIds: chain.map(p => p.id), path: chain.map(p => p.name).join(" / ") };
  }
  for (const row of data.bottles) {
    if (row.bottle.status === "closed") continue; // Retired bottles are omitted by the canonical read view.
    const slot = key(row.bottle.lotId, row.custodyLocationId), lot = lots.get(slot);
    if (!lot || JSON.stringify(lot.identity) !== JSON.stringify(row.identity)) throw new Error("inventory_bottle_lot_observation_conflict");
    if (row.bottle.status === "sealed") sealed.set(slot, (sealed.get(slot) ?? 0) + 1);
    rows.push({ kind: "physical_bottle", status: row.bottle.status, lotId: row.bottle.lotId,
      ...located(row.custodyLocationId, row.locationLabel), identity: row.identity, bottleId: row.bottle.bottleId,
      stateVersion: row.bottle.stateVersion, sealedPackages: row.bottle.status === "sealed" ? 1 : 0,
      openBottles: row.bottle.status === "open" ? 1 : 0, openMl: row.bottle.status === "open" ? row.bottle.remainingMl : 0 });
  }
  for (const lot of data.lots) {
    const remainder = lot.packageCount - (sealed.get(key(lot.lotId, lot.custodyLocationId)) ?? 0);
    if (remainder < 0) throw new Error("inventory_concurrent_sealed_conflict");
    rows.push({ kind: "sealed_remainder", status: "unmaterialized_sealed", lotId: lot.lotId,
      ...located(lot.custodyLocationId, lot.locationLabel), identity: lot.identity, bottleId: null, stateVersion: null,
      sealedPackages: remainder, openBottles: 0, openMl: 0 });
  }
  rows.sort((a, b) => compare(a.lotId, b.lotId) || compare(a.locationId, b.locationId) || compare(a.kind, b.kind) || compare(a.bottleId ?? "", b.bottleId ?? ""));
  return { data, rows };
}
export const INVENTORY_CSV_HEADERS = ["format_version", "observation_started_utc", "observation_completed_utc", "observation_consistency", "observation_notice",
  "tenant_id", "venue_id", "venue", "row_kind", "additive", "status", "lot_id", "location_id", "location_label", "location_path_ids", "location_path",
  "wine_id", "package_id", "producer", "wine", "vintage_kind", "vintage_year", "package_volume_ml", "bottle_id", "state_version", "sealed_packages", "open_bottles", "open_ml"] as const;
export function createInventoryCsv(value: unknown, places: unknown) {
  const { data, rows } = inventoryRows(value, places), observation = data.observation!;
  const prefix = [1, observation.startedAt, observation.completedAt, observation.consistency, INVENTORY_EXPORT_NOTICE, data.scope.tenantId, data.scope.venueId, data.context.venueName];
  const metadata = [...prefix, "observation", "false", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""];
  const records = rows.map(r => [...prefix, r.kind, "true", r.status, r.lotId, r.locationId, r.locationLabel, r.pathIds.join("/"), r.path,
    r.identity.wineId, r.identity.packageId, r.identity.producerName, r.identity.wineName, r.identity.vintageKind, r.identity.vintageYear,
    r.identity.volumeMl, r.bottleId, r.stateVersion, r.sealedPackages, r.openBottles, r.openMl]);
  const csv = [INVENTORY_CSV_HEADERS.map(csvCell).join(","), ...[metadata, ...records].map(row => row.map(csvCell).join(","))].join("\r\n") + "\r\n";
  if (new TextEncoder().encode(csv).length > MAX_INVENTORY_CSV_BYTES) throw new Error("inventory_export_too_large");
  const date = new Date(observation.completedAt).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return { csv, filename: `terroir-inventory-${data.scope.venueId}-${date}.csv`, rowCount: rows.length, observation };
}

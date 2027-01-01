import { csvCell } from "@/domains/pilot/csv";
import { z } from "zod";
import { collectionScopeSchema, collectionWorkspaceSchema, MAX_COLLECTION_ROWS, MAX_COLLECTION_LOCATION_PATH_LENGTH, MAX_COLLECTION_LOCATION_DEPTH, COLLECTION_LOCATION_SEPARATOR, type CollectionWorkspace } from "@/domains/pilot/collection/contract";

const id = collectionScopeSchema.shape.tenantId;
const sourceBottle = collectionWorkspaceSchema.shape.bottles.element;
const sourceIdentity = sourceBottle.shape.identity;
const rowSchema = z.strictObject({ bottleId: id, lotId: id, wineId: id, packageId: id,
  producer: sourceIdentity.shape.producer_name, wine: sourceIdentity.shape.wine_name, vintageKind: sourceIdentity.shape.vintage_kind,
  vintageYear: sourceIdentity.shape.vintage_year, volumeMl: sourceIdentity.shape.volume_ml,
  locationId: id, location: z.string().min(1).max(MAX_COLLECTION_LOCATION_PATH_LENGTH), status: sourceBottle.shape.status,
  remainingMl: sourceBottle.shape.remainingMl, stateVersion: sourceBottle.shape.stateVersion });
export const inventorySnapshotSchema = z.strictObject({ version: z.literal(1), generatedAt: z.string().datetime(),
  actorUserId: id, scope: collectionScopeSchema, collection: collectionWorkspaceSchema.shape.tenantName, rows: z.array(rowSchema).max(MAX_COLLECTION_ROWS) })
  .refine(snapshot => new Set(snapshot.rows.map(row => row.bottleId)).size === snapshot.rows.length);
export type InventorySnapshot = z.infer<typeof inventorySnapshotSchema>;
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

type ConfirmedPlace = { label: string; ids: string[]; available: boolean };
const unavailablePlace = (): ConfirmedPlace => ({ label: "Place unavailable", ids: [], available: false });
/** Index once for inventory-sized lists. Cycles, duplicate IDs and overly deep paths fail closed. */
export function resolveCollectionPlaces(data: Pick<CollectionWorkspace, "locations">) {
  const locations = new Map<string, CollectionWorkspace["locations"][number]>();
  const ambiguous = new Set<string>();
  for (const location of data.locations) {
    if (locations.has(location.id)) ambiguous.add(location.id);
    locations.set(location.id, location);
  }
  const cache = new Map<string, ConfirmedPlace>();
  return (id: string): ConfirmedPlace => {
    const cached = cache.get(id); if (cached) return cached;
    const chain: CollectionWorkspace["locations"] = [];
    const seen = new Set<string>();
    let next: string | null = id;
    while (next !== null) {
      if (seen.has(next) || ambiguous.has(next) || chain.length >= MAX_COLLECTION_LOCATION_DEPTH) {
        const value = unavailablePlace(); cache.set(id, value); return value;
      }
      seen.add(next);
      const location = locations.get(next);
      if (!location) { const value = unavailablePlace(); cache.set(id, value); return value; }
      chain.unshift(location); next = location.parentId;
    }
    const value = chain[0]?.kind === "personal_cellar"
      ? { label: chain.map(location => location.name).join(COLLECTION_LOCATION_SEPARATOR), ids: chain.map(location => location.id), available: true }
      : unavailablePlace();
    cache.set(id, value); return value;
  };
}
/** A hierarchy is confirmed only when exact parents resolve once and reach a cellar root. */
export function collectionPlace(data: Pick<CollectionWorkspace, "locations">, id: string): ConfirmedPlace {
  return resolveCollectionPlaces(data)(id);
}

/** An explicit scalar whitelist: photos, source refs and provider data never enter the export. */
export function inventorySnapshot(value: unknown, generatedAt: string): InventorySnapshot {
  const data = collectionWorkspaceSchema.parse(value);
  const place = resolveCollectionPlaces(data);
  return inventorySnapshotSchema.parse({ version: 1, generatedAt, actorUserId: data.actorUserId,
    scope: data.scope, collection: data.tenantName,
    rows: data.bottles.map(b => ({ bottleId: b.id, lotId: b.lotId, wineId: b.identity.wine_id,
      packageId: b.identity.package_id, producer: b.identity.producer_name, wine: b.identity.wine_name,
      vintageKind: b.identity.vintage_kind, vintageYear: b.identity.vintage_year, volumeMl: b.identity.volume_ml,
      locationId: b.locationId, location: place(b.locationId).label,
      status: b.status, remainingMl: b.remainingMl, stateVersion: b.stateVersion })).sort((a, b) => compare(a.bottleId, b.bottleId)) });
}
export { csvCell } from "@/domains/pilot/csv";
export function inventoryCsv(value: unknown): string {
  const snapshot = inventorySnapshotSchema.parse(value);
  const header = ["snapshot_utc", "collection", "bottle_id", "lot_id", "wine_id", "package_id", "producer", "wine",
    "vintage_kind", "vintage_year", "volume_ml", "location_id", "location", "status", "remaining_ml", "state_version"];
  const rows = [...snapshot.rows].sort((a, b) => compare(a.bottleId, b.bottleId)).map(r => [snapshot.generatedAt,
    snapshot.collection, r.bottleId, r.lotId, r.wineId, r.packageId, r.producer, r.wine, r.vintageKind, r.vintageYear,
    r.volumeMl, r.locationId, r.location, r.status, r.remainingMl, r.stateVersion].map(csvCell).join(","));
  return [header.map(csvCell).join(","), ...rows].join("\r\n") + "\r\n";
}

export type InventorySort = "wine" | "location" | "vintage" | "status";
type CollectionBottle = CollectionWorkspace["bottles"][number];

export type IndexedCollectionBottle = {
  bottle: CollectionBottle;
  locationIds: readonly string[];
  searchText: string;
  wineKey: string;
  locationKey: string;
};

export function normalizeCollectionText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Precomputes normalized search text, place ancestry, and sort keys once per workspace load. */
export function indexCollectionBottles(data: CollectionWorkspace): IndexedCollectionBottle[] {
  const place = resolveCollectionPlaces(data);
  return data.bottles.map((bottle) => {
    const resolved = place(bottle.locationId);
    return {
      bottle,
      locationIds: resolved.ids,
      searchText: normalizeCollectionText(
        `${bottle.identity.producer_name} ${bottle.identity.wine_name} ${bottle.identity.vintage_year ?? bottle.identity.vintage_kind} ${resolved.label} ${bottle.id}`,
      ),
      wineKey: normalizeCollectionText(`${bottle.identity.wine_name} ${bottle.identity.producer_name}`),
      locationKey: normalizeCollectionText(resolved.label),
    };
  });
}

/** Filters pre-indexed bottles by search query and place without re-normalizing bottle text. */
export function matchIndexedBottles(
  index: readonly IndexedCollectionBottle[],
  query: string,
  locationId: string,
): IndexedCollectionBottle[] {
  const q = normalizeCollectionText(query.trim());
  if (!q && !locationId) return [...index];
  return index.filter(
    (entry) => (!locationId || entry.bottle.locationId === locationId || entry.locationIds.includes(locationId))
      && (!q || entry.searchText.includes(q)),
  );
}

/** Applies bottle status filter and deterministic sort using precomputed sort keys. */
export function sortIndexedBottles(
  entries: readonly IndexedCollectionBottle[],
  status: string,
  sort: InventorySort,
): CollectionBottle[] {
  const filtered = status ? entries.filter((entry) => entry.bottle.status === status) : [...entries];
  if (sort === "vintage") {
    filtered.sort((a, b) => (b.bottle.identity.vintage_year ?? -1) - (a.bottle.identity.vintage_year ?? -1) || compare(a.bottle.id, b.bottle.id));
  } else if (sort === "location") {
    filtered.sort((a, b) => compare(a.locationKey, b.locationKey) || compare(a.bottle.id, b.bottle.id));
  } else if (sort === "status") {
    filtered.sort((a, b) => compare(a.bottle.status, b.bottle.status) || compare(a.bottle.id, b.bottle.id));
  } else {
    filtered.sort((a, b) => compare(a.wineKey, b.wineKey) || compare(a.bottle.id, b.bottle.id));
  }
  return filtered.map((entry) => entry.bottle);
}

export function filterInventory(data: CollectionWorkspace, query: string, locationId: string, status: string, sort: InventorySort) {
  return sortIndexedBottles(matchIndexedBottles(indexCollectionBottles(data), query, locationId), status, sort);
}

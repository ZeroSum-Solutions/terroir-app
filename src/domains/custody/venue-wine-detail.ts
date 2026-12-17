import type { AvailabilityRow } from "./availability";
import type { LocatedBottle, StockIdentity } from "./stock-read";
import { holdsStock } from "./venue-wines";

/** One individually prepared, still active physical bottle. Read-only. */
export type VenueWineDetailBottle = {
  bottleId: string; lotId: string; status: "sealed" | "open";
  remainingMl: number; capturedCapacityMl: number; stateVersion: number;
};
/** One place's observed quantities for one wine and bottle format. Unknown stays null, never zero. */
export type VenueWineDetailPlace = {
  custodyLocationId: string; label: string;
  sealedPackages: number | null; unpreparedPackages: number | null; preparedSealed: number;
  openBottles: number; remainingOpenMl: number; conflicting: boolean;
  bottles: VenueWineDetailBottle[];
};
export type VenueWineDetail = { packageId: string; identity: StockIdentity; places: VenueWineDetailPlace[] };

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const statusRank = (status: VenueWineDetailBottle["status"]) => status === "open" ? 0 : 1;
const byStatusThenId = (a: VenueWineDetailBottle, b: VenueWineDetailBottle) =>
  statusRank(a.status) - statusRank(b.status) || compareId(a.bottleId, b.bottleId);
// Same place order as the venue wine roll-up: label, then ID.
const byLabel = (a: VenueWineDetailPlace, b: VenueWineDetailPlace) =>
  collator.compare(a.label, b.label) || compareId(a.custodyLocationId, b.custodyLocationId);

/** Active (not closed) bottles of this package, grouped by place. Lot materialization counts are never used. */
function activeBottlesByPlace(bottles: LocatedBottle[], packageId: string, placeId: string | undefined) {
  const byPlace = new Map<string, VenueWineDetailBottle[]>();
  for (const located of bottles) {
    const { bottle } = located;
    if (bottle.status === "closed" || located.identity.packageId !== packageId) continue;
    if (placeId && located.custodyLocationId !== placeId) continue;
    const list = byPlace.get(located.custodyLocationId) ?? [];
    list.push({ bottleId: bottle.bottleId, lotId: bottle.lotId, status: bottle.status, remainingMl: bottle.remainingMl,
      capturedCapacityMl: bottle.capturedCapacityMl, stateVersion: bottle.stateVersion });
    byPlace.set(located.custodyLocationId, list);
  }
  return byPlace;
}

/**
 * Breaks one wine and bottle format down by place, with its prepared bottle IDs.
 * With a non-empty placeId only that place is read. Returns null when no row matches.
 * Inputs are not changed.
 */
export function buildVenueWineDetail(rows: AvailabilityRow[], bottles: LocatedBottle[], packageId: string, placeId?: string): VenueWineDetail | null {
  const matching = rows.filter((row) => holdsStock(row) && row.packageId === packageId && (!placeId || row.custodyLocationId === placeId));
  if (matching.length === 0) return null;
  const bottlesByPlace = activeBottlesByPlace(bottles, packageId, placeId);
  const places = matching.map((row): VenueWineDetailPlace => row.conflicting ? {
    custodyLocationId: row.custodyLocationId, label: row.locationLabel,
    // Records that changed during the read never become quantities.
    sealedPackages: null, unpreparedPackages: null, preparedSealed: 0, openBottles: 0, remainingOpenMl: 0,
    conflicting: true, bottles: [],
  } : {
    custodyLocationId: row.custodyLocationId, label: row.locationLabel,
    sealedPackages: row.sealedPackages, unpreparedPackages: row.unmaterializedPackages,
    preparedSealed: row.preparedSealed, openBottles: row.openBottles, remainingOpenMl: row.remainingOpenMl,
    conflicting: false,
    bottles: [...(bottlesByPlace.get(row.custodyLocationId) ?? [])].sort(byStatusThenId),
  });
  return { packageId, identity: matching[0].identity, places: places.sort(byLabel) };
}

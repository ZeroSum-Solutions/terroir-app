import { parseStockWorkspace, type StockIdentity, type StockObservation, type StockWorkspace } from "./stock-read";

export type AvailabilityRow = {
  key: string; packageId: string; custodyLocationId: string; locationLabel: string;
  identity: StockIdentity; sealedPackages: number | null; preparedSealed: number;
  unmaterializedPackages: number | null; openBottles: number; remainingOpenMl: number;
  conflicting: boolean;
};
export type AvailabilityReadState = "current" | "refreshing" | "stale";
export type AvailabilityFreshness = "current" | "refreshing" | "stale" | "unavailable";
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const add = (left: number, right: number) => {
  const result = left + right;
  if (!Number.isSafeInteger(result)) throw new Error("availability_quantity_overflow");
  return result;
};

/** These are observed balances, not a new stock writer or a promise of sellability. */
export function summarizeAvailability(input: StockWorkspace): AvailabilityRow[] {
  const data = parseStockWorkspace(input);
  const rows = new Map<string, AvailabilityRow>();
  const sealedByPlace = new Map<string, number>();
  const balanceByPlace = new Map<string, number>();
  const lotGroup = new Map<string, string>();
  const getRow = (identity: StockIdentity, locationId: string, locationLabel: string) => {
    const key = `${identity.packageId}:${locationId}`;
    const previous = rows.get(key);
    if (previous) {
      if (JSON.stringify(previous.identity) !== JSON.stringify(identity)) throw new Error("availability_identity_conflict");
      if (previous.locationLabel !== locationLabel) previous.conflicting = true;
      return previous;
    }
    const row: AvailabilityRow = { key, packageId: identity.packageId, custodyLocationId: locationId,
      locationLabel, identity, sealedPackages: null, preparedSealed: 0, unmaterializedPackages: null,
      openBottles: 0, remainingOpenMl: 0, conflicting: false };
    rows.set(key, row);
    return row;
  };
  for (const lot of data.lots) {
    const row = getRow(lot.identity, lot.custodyLocationId, lot.locationLabel);
    const place = `${lot.lotId}:${lot.custodyLocationId}`;
    balanceByPlace.set(place, lot.packageCount);
    lotGroup.set(place, row.key);
    row.sealedPackages = add(row.sealedPackages ?? 0, lot.packageCount);
  }
  for (const located of data.bottles) {
    if (located.bottle.status === "closed") continue;
    const row = getRow(located.identity, located.custodyLocationId, located.locationLabel);
    if (located.bottle.status === "open") {
      row.openBottles = add(row.openBottles, 1);
      row.remainingOpenMl = add(row.remainingOpenMl, located.bottle.remainingMl);
    } else {
      row.preparedSealed = add(row.preparedSealed, 1);
      const place = `${located.bottle.lotId}:${located.custodyLocationId}`;
      sealedByPlace.set(place, add(sealedByPlace.get(place) ?? 0, 1));
      // A concurrent move or opening between the queries can make these disagree.
      if (!balanceByPlace.has(place) || lotGroup.get(place) !== row.key) {
        row.conflicting = true;
        const actualGroup = lotGroup.get(place);
        if (actualGroup) rows.get(actualGroup)!.conflicting = true;
      }
    }
  }
  for (const [place, count] of sealedByPlace) {
    const balance = balanceByPlace.get(place);
    const group = lotGroup.get(place);
    if (balance !== undefined && count > balance && group) rows.get(group)!.conflicting = true;
  }
  for (const row of rows.values()) {
    if (row.sealedPackages !== null && !row.conflicting) {
      // available_sealed already includes prepared sealed IDs. materializedCount is
      // whole-lot (including open/closed IDs), so it is never an additive quantity here.
      row.unmaterializedPackages = row.sealedPackages - row.preparedSealed;
    }
  }
  return [...rows.values()].sort((a, b) => compare(a.locationLabel, b.locationLabel)
    || compare(a.identity.wineName, b.identity.wineName) || compare(a.key, b.key));
}

export function availabilityFreshness(observation: StockObservation | undefined, now: number,
  readState: AvailabilityReadState = "current", maximumAgeMs = 60_000): AvailabilityFreshness {
  if (!observation) return "unavailable";
  const end = Date.parse(observation.completedAt);
  if (!Number.isFinite(now) || !Number.isFinite(end) || now < end - 5000
    || now - Date.parse(observation.startedAt) >= maximumAgeMs || readState === "stale") return "stale";
  return readState === "refreshing" ? "refreshing" : "current";
}

import { summarizeAvailability, type AvailabilityRow } from "@/domains/custody/availability";
import type { StockIdentity, StockWorkspace } from "@/domains/custody/stock-read";

export type LivePlace = { id: string; label: string; count: number; unsettled: boolean; rows: AvailabilityRow[] };
export type LiveCellarView = { sealed: number; open: number; openMl: number; unsettled: boolean; places: LivePlace[] };

/**
 * One venue's stock as places. Counts are sealed bottles. A place whose reads
 * disagree is marked, so its number is never shown as settled.
 */
export function liveCellar(data: StockWorkspace): LiveCellarView {
  const places = new Map<string, LivePlace>();
  let sealed = 0, open = 0, openMl = 0, unsettled = false;
  for (const row of summarizeAvailability(data)) {
    const count = row.sealedPackages ?? row.preparedSealed;
    if (count === 0 && row.openBottles === 0 && !row.conflicting) continue;
    const place = places.get(row.custodyLocationId) ?? { id: row.custodyLocationId, label: row.locationLabel, count: 0, unsettled: false, rows: [] };
    place.count += count;
    place.unsettled ||= row.conflicting;
    place.rows.push(row);
    places.set(place.id, place);
    sealed += count; open += row.openBottles; openMl += row.remainingOpenMl; unsettled ||= row.conflicting;
  }
  return { sealed, open, openMl, unsettled, places: [...places.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)) };
}

export function wineTitle(identity: StockIdentity): string {
  const vintage = identity.vintageKind === "year" && identity.vintageYear ? ` ${identity.vintageYear}` : identity.vintageKind === "non_vintage" ? " NV" : "";
  return `${identity.wineName}${vintage}`;
}
export function rowAmount(row: AvailabilityRow): string {
  const sealed = row.sealedPackages ?? row.preparedSealed;
  return [sealed > 0 || row.openBottles === 0 ? `${sealed} sealed` : "", row.openBottles > 0 ? `${row.openBottles} open` : ""].filter(Boolean).join(", ");
}

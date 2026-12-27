import { summarizeAvailability } from "@/domains/custody/availability";
import type { StockIdentity, StockWorkspace } from "@/domains/custody/stock-read";
import { summarizeVenueWines, venuePlaces, venueWineTotals, type VenueWine } from "@/domains/custody/venue-wines";

/** A count is null when the records do not settle it. It is never shown as a number. */
export type LivePlace = { id: string; label: string; count: number | null; unsettled: boolean; wines: VenueWine[] };
export type LiveCellarView = { sealed: number | null; open: number; openMl: number; unsettled: boolean; places: LivePlace[] };

/** One venue's stock as places, counted the way Service counts it. Null when the records contradict each other. */
export function liveCellar(data: StockWorkspace): LiveCellarView | null {
  try {
    const rows = summarizeAvailability(data);
    const wines = summarizeVenueWines(rows);
    const totals = venueWineTotals(wines);
    // The whole-venue pass above already refused conflicting descriptions, so each place can be read from its own rows.
    const byPlace = new Map<string, typeof rows>();
    for (const row of rows) {
      const here = byPlace.get(row.custodyLocationId);
      if (here) here.push(row); else byPlace.set(row.custodyLocationId, [row]);
    }
    const places = venuePlaces(rows).map(({ id, text }): LivePlace => {
      const here = summarizeVenueWines(byPlace.get(id) ?? []);
      return { id, label: text, count: venueWineTotals(here).sealedPackages, unsettled: here.some((wine) => wine.conflicting), wines: here };
    });
    return {
      sealed: totals.sealedPackages, open: totals.openBottles, openMl: totals.remainingOpenMl, unsettled: wines.some((wine) => wine.conflicting),
      places: places.sort((a, b) => (b.count ?? -1) - (a.count ?? -1) || a.label.localeCompare(b.label)),
    };
  } catch { return null; }
}

export function wineTitle(identity: StockIdentity): string {
  const vintage = identity.vintageKind === "year" && identity.vintageYear ? ` ${identity.vintageYear}` : identity.vintageKind === "non_vintage" ? " NV" : "";
  return `${identity.wineName}${vintage}`;
}
export function wineAmount(wine: VenueWine): string {
  if (wine.conflicting) return "Changed while loading";
  const sealed = wine.sealedPackages === null ? "Sealed unknown" : wine.sealedPackages > 0 || wine.openBottles === 0 ? `${wine.sealedPackages} sealed` : "";
  return [sealed, wine.openBottles > 0 ? `${wine.openBottles} open` : ""].filter(Boolean).join(", ");
}

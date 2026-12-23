import { callList, type ListRpcOptions } from "@/adapters/pilot/list/rpc";
import { forVenue, type VenueRef } from "@/adapters/pilot/list/wine-list";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { setPricesResultSchema, winePricesSchema, type SetPricesRequest, type WinePrices } from "@/domains/pilot/pricing/contract";

/**
 * Prices of up to 200 wines at one venue: of those on its list now, for owners too, since a removed or corrected wine has
 * a history but no price now. `offList` adds the others, with the price that would apply if the wine went back on now: a
 * planned one can have started since it was removed. The database refuses it to anyone but an owner. No cost is asked for
 * or given.
 */
export async function readWinePrices(client: ReceivingDb, venue: VenueRef, packageIds: readonly string[], options: ListRpcOptions & { offList?: boolean } = {}): Promise<WinePrices> {
  const { offList = false, ...rpc } = options;
  return forVenue(venue, await callList(client, "pilot_read_wine_prices", {
    p_business_id: venue.businessId, p_venue_id: venue.venueId, p_package_ids: [...new Set(packageIds)], p_off_list: offList,
  }, winePricesSchema, rpc));
}

/** Who may save, the stored answer and every check of a line are the database's (0185): nothing is looked at before it is asked. */
export async function setWinePrices(client: ReceivingDb, request: SetPricesRequest, options?: ListRpcOptions) {
  return forVenue(request, await callList(client, "pilot_set_wine_prices", {
    p_request_key: request.requestKey, p_business_id: request.businessId, p_venue_id: request.venueId, p_currency: request.currency, p_time_zone: request.timeZone,
    // Exactly these eight fields per line.
    p_lines: request.lines.map(({ approvalId, serving, pourMl, expectedPriceId, expectedCurrentPriceId, amountMinor, taxBasis, startsAt }) =>
      ({ approvalId, serving, pourMl, expectedPriceId, expectedCurrentPriceId, amountMinor, taxBasis, startsAt })),
  }, setPricesResultSchema, options));
}

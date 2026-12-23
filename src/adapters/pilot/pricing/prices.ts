import { callList, type ListRpcOptions } from "@/adapters/pilot/list/rpc";
import { forVenue, type VenueRef } from "@/adapters/pilot/list/wine-list";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { setPricesResultSchema, winePricesSchema, type SetPricesRequest, type WinePrices } from "@/domains/pilot/pricing/contract";

/** Prices of up to 200 wines at one venue; for a caller who is not an owner, of wines on the list today only. No cost is asked for or given. */
export async function readWinePrices(client: ReceivingDb, venue: VenueRef, packageIds: readonly string[], options?: ListRpcOptions): Promise<WinePrices> {
  return forVenue(venue, await callList(client, "pilot_read_wine_prices", {
    p_business_id: venue.businessId, p_venue_id: venue.venueId, p_package_ids: [...new Set(packageIds)],
  }, winePricesSchema, options));
}

export async function setWinePrices(client: ReceivingDb, request: SetPricesRequest, options?: ListRpcOptions) {
  return forVenue(request, await callList(client, "pilot_set_wine_prices", {
    p_request_key: request.requestKey, p_business_id: request.businessId, p_venue_id: request.venueId, p_currency: request.currency,
    // Migration 0186 takes a time zone with a later start, and only then.
    p_lines: request.lines.map(({ approvalId, serving, pourMl, expectedPriceId, expectedCurrentPriceId, amountMinor, taxBasis, startsAt }) =>
      ({ approvalId, serving, pourMl, expectedPriceId, expectedCurrentPriceId, amountMinor, taxBasis, startsAt, timeZone: startsAt === null ? null : request.timeZone })),
  }, setPricesResultSchema, options));
}

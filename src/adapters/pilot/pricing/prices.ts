import { callList, type ListRpcOptions } from "@/adapters/pilot/list/rpc";
import type { VenueRef } from "@/adapters/pilot/list/wine-list";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { setPricesResultSchema, winePricesSchema, type SetPricesRequest } from "@/domains/pilot/pricing/contract";

/** Prices of up to 200 wines at one venue. No cost is asked for or given. */
export function readWinePrices(client: ReceivingDb, venue: VenueRef, packageIds: readonly string[], options?: ListRpcOptions) {
  return callList(client, "pilot_read_wine_prices", {
    p_business_id: venue.businessId, p_venue_id: venue.venueId, p_package_ids: [...new Set(packageIds)],
  }, winePricesSchema, options);
}

export function setWinePrices(client: ReceivingDb, request: SetPricesRequest, options?: ListRpcOptions) {
  return callList(client, "pilot_set_wine_prices", {
    p_request_key: request.requestKey, p_business_id: request.businessId, p_venue_id: request.venueId, p_currency: request.currency, p_lines: request.lines,
  }, setPricesResultSchema, options);
}

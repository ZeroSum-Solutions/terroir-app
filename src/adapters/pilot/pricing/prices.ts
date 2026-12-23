import { readOnList } from "@/adapters/pilot/list/catalog";
import { callList, ListRefusal, type ListRpcOptions } from "@/adapters/pilot/list/rpc";
import { forVenue, type VenueRef } from "@/adapters/pilot/list/wine-list";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { compareInstants } from "@/domains/analytics/market/history/instant";
import { setPricesResultSchema, winePricesSchema, type SetPricesRequest, type WinePrices } from "@/domains/pilot/pricing/contract";
import { venueInstants } from "@/domains/pilot/pricing/venue-instant";

/**
 * Prices of up to 200 wines at one venue: of those on its list now, for owners too, since a removed or corrected wine has
 * a history but no price now. `offList` adds the last prices of the others, and the database refuses it to anyone but an
 * owner. No cost is asked for or given.
 */
export async function readWinePrices(client: ReceivingDb, venue: VenueRef, packageIds: readonly string[], options: ListRpcOptions & { offList?: boolean } = {}): Promise<WinePrices> {
  const { offList = false, ...rpc } = options;
  return forVenue(venue, await callList(client, "pilot_read_wine_prices", {
    p_business_id: venue.businessId, p_venue_id: venue.venueId, p_package_ids: [...new Set(packageIds)], p_off_list: offList,
  }, winePricesSchema, rpc));
}

/**
 * A first look for the plainest message. The database checks all of this again inside the save (0185), and only that
 * counts: the price in effect, the time zone, one planned change per price and not the same one twice, and that only a
 * bottle gets a bottle price. A line whose newest price is not the one the person saw is left to the database: this same
 * request may already be saved, and then its answer is given.
 */
async function checkPrices(client: ReceivingDb, request: SetPricesRequest, options?: ListRpcOptions): Promise<void> {
  const starts = request.lines.map((line) => {
    if (line.startsAt === null) return null;
    const moments = venueInstants(line.startsAt, request.timeZone!);
    if (moments === null || moments.length === 0) throw new ListRefusal("LIST_START_INVALID");
    if (moments.length > 1) throw new ListRefusal("LIST_START_REPEATED");
    return moments[0].toISOString();
  });
  const wines = new Map((await readOnList(client, request, "approval_id", request.lines.map((line) => line.approvalId))).map((wine) => [wine.approvalId, wine]));
  const prices = await readWinePrices(client, request, [...wines.values()].map((wine) => wine.packageId), options);
  // Not an owner any more: the save itself refuses, and says so.
  if (!prices.canEdit) return;
  for (const [index, line] of request.lines.entries()) {
    const wine = wines.get(line.approvalId);
    if (!wine) continue;
    if (line.serving === "bottle" && line.amountMinor !== null && wine.packageKind !== "bottle") throw new ListRefusal("LIST_BOTTLE_ONLY");
    const series = prices.prices.find((item) => item.packageId === wine.packageId && item.pourMl === line.pourMl);
    if ((series?.newestPriceId ?? null) !== line.expectedPriceId) continue;
    if ((series?.current?.priceId ?? null) !== line.expectedCurrentPriceId) throw new ListRefusal("LIST_PRICE_STALE");
    const start = starts[index];
    if (start === null) continue;
    if (prices.timeZone !== request.timeZone) throw new ListRefusal("LIST_TIME_ZONE_CHANGED");
    if (!series?.next) continue;
    const order = compareInstants(start, series.next.from);
    if (order > 0) throw new ListRefusal("LIST_PLAN_WAITING");
    // The end of a price has no currency.
    const currency = line.amountMinor === null ? null : request.currency;
    if (order === 0 && series.next.amountMinor === line.amountMinor && series.next.taxBasis === line.taxBasis && series.next.currency === currency) throw new ListRefusal("LIST_PLAN_SAME");
  }
}

export async function setWinePrices(client: ReceivingDb, request: SetPricesRequest, options?: ListRpcOptions) {
  await checkPrices(client, request, options);
  return forVenue(request, await callList(client, "pilot_set_wine_prices", {
    p_request_key: request.requestKey, p_business_id: request.businessId, p_venue_id: request.venueId, p_currency: request.currency, p_time_zone: request.timeZone,
    // Exactly these eight fields per line.
    p_lines: request.lines.map(({ approvalId, serving, pourMl, expectedPriceId, expectedCurrentPriceId, amountMinor, taxBasis, startsAt }) =>
      ({ approvalId, serving, pourMl, expectedPriceId, expectedCurrentPriceId, amountMinor, taxBasis, startsAt })),
  }, setPricesResultSchema, options));
}

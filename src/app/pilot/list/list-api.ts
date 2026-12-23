import { z } from "zod";
import { listPageSchema, type ListView } from "@/domains/pilot/list/contract";
import { marginsSchema, winePricesSchema, type MarginRow, type PriceSeries } from "@/domains/pilot/pricing/contract";
import { sendSetup, type Sent } from "../setup/setup-api";

export type VenueChoice = { businessId: string; venueId: string };
export const LIST_URL = "/api/pilot/list";
export const PRICES_URL = "/api/pilot/list/prices";
const BATCH = 50;

const address = (path: string, venue: VenueChoice, more: Record<string, string>) =>
  `${path}?${new URLSearchParams({ businessId: venue.businessId, venueId: venue.venueId, ...more })}`;

export function readListPage(venue: VenueChoice, page: { view: ListView; search: string; after?: string }, signal?: AbortSignal) {
  const more: Record<string, string> = { view: page.view };
  if (page.search) more.search = page.search;
  if (page.after) more.after = page.after;
  return sendSetup(address(LIST_URL, venue, more), listPageSchema, { signal });
}

async function inBatches<T, R>(venue: VenueChoice, path: string, ids: readonly string[], schema: z.ZodType<T>, rows: (value: T) => R[]): Promise<Sent<R[]>> {
  const all: R[] = [];
  for (let index = 0; index < ids.length; index += BATCH) {
    const sent = await sendSetup(address(path, venue, { packageIds: ids.slice(index, index + BATCH).join(",") }), schema);
    if (!sent.ok) return sent;
    all.push(...rows(sent.data));
  }
  return { ok: true, data: all };
}
export function readPrices(venue: VenueChoice, ids: readonly string[]): Promise<Sent<PriceSeries[]>> {
  return inBatches(venue, PRICES_URL, ids, winePricesSchema, (value) => value.prices);
}
export function readMargins(venue: VenueChoice, ids: readonly string[]): Promise<Sent<MarginRow[]>> {
  return inBatches(venue, "/api/pilot/list/margins", ids, marginsSchema, (value) => value.rows);
}

/** Whether the change may have been saved although no clear answer came. Sending the same thing again is safe. */
export function outcomeUnknown(sent: Sent<unknown>): boolean {
  return !sent.ok && (sent.status === 0 || sent.status === 408 || sent.status === 429 || sent.status >= 500);
}
export const UNKNOWN_WORDS = "We couldn't confirm whether that was saved. Send it again: nothing is saved twice.";

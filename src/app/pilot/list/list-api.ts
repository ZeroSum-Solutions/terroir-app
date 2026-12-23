import { z } from "zod";
import { sameWine } from "@/domains/pilot/list/answers";
import { LIST_SEARCH_LIMIT, listPageSchema, type ListPage, type ListView, type ReplaceTarget } from "@/domains/pilot/list/contract";
import { marginsSchema, pricesAnswerSchema, type MarginRow, type PriceSeries } from "@/domains/pilot/pricing/contract";
import type { WineLine } from "@/domains/setup/onboarding-contract";
import { sendSetup, type Sent } from "../setup/setup-api";

export type VenueChoice = { businessId: string; venueId: string };
/** The venue asked for and the account the page was opened with. An answer for any other pair is treated as lost access. */
export type Asked = VenueChoice & { accountId: string };
export const LIST_URL = "/api/pilot/list";
export const PRICES_URL = "/api/pilot/list/prices";
const BATCH = 50;

const address = (path: string, venue: VenueChoice, more: Record<string, string>) =>
  `${path}?${new URLSearchParams({ businessId: venue.businessId, venueId: venue.venueId, ...more })}`;
const sameVenue = (venue: VenueChoice, answer: VenueChoice) => answer.businessId === venue.businessId && answer.venueId === venue.venueId;
export const OTHER_ANSWER = { ok: false, status: 403, code: "LIST_OTHER_ANSWER", message: "Your access changed. Open the wine list again." } as const;

/** Whether an answer means the caller may no longer see this page: everything read earlier leaves the screen. */
export const accessLost = (sent: { status: number }) => sent.status === 401 || sent.status === 403;

export async function readListPage(venue: VenueChoice, page: { view: ListView; search: string; after?: string }, signal?: AbortSignal): Promise<Sent<ListPage>> {
  const more: Record<string, string> = { view: page.view };
  if (page.search) more.search = page.search;
  if (page.after) more.after = page.after;
  const sent = await sendSetup(address(LIST_URL, venue, more), listPageSchema, { signal });
  if (sent.ok && !(sameVenue(venue, sent.data.list) && sameVenue(venue, sent.data.prices) && sent.data.list.view === page.view)) return OTHER_ANSWER;
  return sent;
}

async function inBatches<T extends Asked, R>(asked: Asked, path: string, ids: readonly string[], schema: z.ZodType<T>, rows: (value: T) => R[], more: Record<string, string> = {}): Promise<Sent<R[]>> {
  const all: R[] = [];
  for (let index = 0; index < ids.length; index += BATCH) {
    const sent = await sendSetup(address(path, asked, { packageIds: ids.slice(index, index + BATCH).join(","), ...more }), schema);
    if (!sent.ok) return sent;
    if (!sameVenue(asked, sent.data) || sent.data.accountId !== asked.accountId) return OTHER_ANSWER;
    all.push(...rows(sent.data));
  }
  return { ok: true, data: all };
}
export function readPrices(asked: Asked, ids: readonly string[]): Promise<Sent<PriceSeries[]>> {
  return inBatches(asked, PRICES_URL, ids, pricesAnswerSchema, (value) => value.prices);
}
/** For the price form; `offList` asks for the last prices of wines off the list too. An answer given to someone who is not an owner any more counts as lost access. */
export async function readOwnerPrices(asked: Asked, ids: readonly string[], offList = false): Promise<Sent<PriceSeries[]>> {
  const sent = await inBatches(asked, PRICES_URL, ids, pricesAnswerSchema, (value) => [value], offList ? { offList: "yes" } : {});
  if (!sent.ok) return sent;
  return sent.data.every((value) => value.canEdit) ? { ok: true, data: sent.data.flatMap((value) => value.prices) } : OTHER_ANSWER;
}
export function readMargins(asked: Asked, ids: readonly string[]): Promise<Sent<MarginRow[]>> {
  return inBatches(asked, "/api/pilot/list/margins", ids, marginsSchema, (value) => value.rows);
}

/** What a corrected wine is on this list right now, so the person confirms what will really happen. */
export async function findTarget(asked: Asked, wine: WineLine): Promise<Sent<ReplaceTarget>> {
  const search = `${wine.producer} ${wine.wine}`.slice(0, LIST_SEARCH_LIMIT).trim();
  for (const view of ["listed", "removed"] as const) {
    let after: string | undefined;
    do {
      const sent = await readListPage(asked, { view, search, after });
      if (!sent.ok) return sent;
      if (sent.data.accountId !== asked.accountId) return OTHER_ANSWER;
      const found = sent.data.list.wines.find((row) => sameWine(wine, row));
      if (found) return { ok: true, data: { state: view, approvalId: found.approvalId } };
      after = sent.data.list.nextCursor ?? undefined;
    } while (after !== undefined);
  }
  return { ok: true, data: { state: "new" } };
}

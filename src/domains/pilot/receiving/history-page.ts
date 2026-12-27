import { z } from "zod";
import { receiptCostSchema } from "./cost";
import { historyRowSchema } from "./history";
import { historySearchPatterns, historySearchWords } from "./history-search";
import { receiptCorrectionsSchema } from "./receipt-corrections";
import { receivingId, receivingScopeSchema } from "./review-draft";
import type { PilotScope } from "./types";

/**
 * The contract for one page of past receipts: what may be asked for, where the
 * next page starts and what comes back.
 *
 * Receipts run newest first by (received time, receipt id). Both are fixed when
 * a receipt is saved, so a cursor stays valid while new receipts arrive above it.
 */
export const HISTORY_PAGE_RECEIPTS = 50;
export const HISTORY_SEARCH_MAX = 60;
export const HISTORY_SEARCH_WORDS = 8;
/** The most wines one request may name. A caller with more asks in parts. */
export const HISTORY_WINES_MAX = 20;

const timestamp = z.string().max(40).datetime({ offset: true });

/** The last receipt of a page. `receivedAt` is the database's own text, so equal and sub-millisecond times keep their order. */
export type HistoryPosition = { receivedAt: string; receiptId: string };

export type HistoryFilter = {
  /** Words that must each appear in the producer, the wine, the vintage or the invoice reference. */
  search: string;
  /** Received at or after this moment. */
  from: string | null;
  /** Received before this moment. */
  before: string | null;
  /** One receipt only. */
  receiptId: string | null;
  /** Receipts that hold at least one of these packages. Empty means any wine. */
  packageIds: readonly string[];
};
export const ALL_RECEIPTS: HistoryFilter = { search: "", from: null, before: null, receiptId: null, packageIds: [] };

export const HISTORY_SEARCH_TOO_LONG = "That search is too long. Shorten it.";

/** What is wrong with a filter, in words for the person who typed it, or null. */
export function historyFilterProblem(filter: HistoryFilter): string | null {
  if (filter.search.length > HISTORY_SEARCH_MAX || historySearchWords(filter.search).length > HISTORY_SEARCH_WORDS) {
    return `Search with up to ${HISTORY_SEARCH_WORDS} words and ${HISTORY_SEARCH_MAX} characters.`;
  }
  if (!historySearchPatterns(filter.search)) return HISTORY_SEARCH_TOO_LONG;
  if (filter.from && filter.before && Date.parse(filter.from) >= Date.parse(filter.before)) return "The first day must not be after the last day.";
  return null;
}

const cursorSchema = z.tuple([z.literal("1"), receivingId, receivingId, receivingId, timestamp]);

/** The browser hands it back as it came. It names its venue so that a page address cannot be carried to another one. */
export function encodeHistoryCursor(scope: PilotScope, position: HistoryPosition): string {
  return ["1", scope.businessId.toLowerCase(), scope.venueId.toLowerCase(), position.receiptId, position.receivedAt].join("~");
}

/** Null for anything that is not a cursor this venue was given. */
export function decodeHistoryCursor(scope: PilotScope, text: string): HistoryPosition | null {
  const parsed = cursorSchema.safeParse(text.split("~"));
  if (!parsed.success) return null;
  const [, businessId, venueId, receiptId, receivedAt] = parsed.data;
  return businessId === scope.businessId.toLowerCase() && venueId === scope.venueId.toLowerCase() ? { receivedAt, receiptId } : null;
}

export type HistoryRequest = { filter: HistoryFilter; after: HistoryPosition | null };

/** The wines asked for, each once. A list that can’t be read as it was meant is refused: dropping a bad entry would hide that wine’s receipts. */
const wineListSchema = z.array(receivingId.transform((id) => id.toLowerCase())).min(1).max(HISTORY_WINES_MAX)
  .refine((ids) => new Set(ids).size === ids.length);

/** Reads a page request from the address, or says why it is refused. A parameter given twice is refused, never guessed at. */
export function parseHistoryRequest(params: URLSearchParams, scope: PilotScope): HistoryRequest | { refused: string } {
  const unreadable = { refused: "That search can’t be read. Clear it and try again." };
  const one: Record<string, string | null> = {};
  for (const name of ["q", "from", "before", "receiptId", "packageIds", "cursor"]) {
    const values = params.getAll(name);
    if (values.length > 1) return unreadable;
    one[name] = values[0] ?? null;
  }
  const parsed = z.object({ from: timestamp.nullable(), before: timestamp.nullable(), receiptId: receivingId.nullable(), packageIds: wineListSchema.nullable() })
    .safeParse({ from: one.from, before: one.before, receiptId: one.receiptId, packageIds: one.packageIds?.split(",") ?? null });
  if (!parsed.success) return unreadable;
  const filter = { search: (one.q ?? "").trim(), from: parsed.data.from, before: parsed.data.before, receiptId: parsed.data.receiptId?.toLowerCase() ?? null,
    packageIds: parsed.data.packageIds ?? [] };
  const problem = historyFilterProblem(filter);
  if (problem) return { refused: problem };
  if (one.cursor === null) return { filter, after: null };
  const after = decodeHistoryCursor(scope, one.cursor);
  return after ? { filter, after } : { refused: "That page of receipts isn’t from this venue. Start again from the newest receipt." };
}

/** The address parameters for a page, without the venue. */
export function historyRequestParams(filter: HistoryFilter, cursor: string | null): URLSearchParams {
  const params = new URLSearchParams();
  if (filter.search.trim()) params.set("q", filter.search.trim());
  if (filter.from) params.set("from", filter.from);
  if (filter.before) params.set("before", filter.before);
  if (filter.receiptId) params.set("receiptId", filter.receiptId);
  if (filter.packageIds.length) params.set("packageIds", filter.packageIds.join(","));
  if (cursor) params.set("cursor", cursor);
  return params;
}

/** A recorded cost. `cost` is null when what was recorded is not one plain amount for this receipt’s wine. */
export const receiptCostViewSchema = z.strictObject({ receiptId: receivingId, cost: receiptCostSchema.nullable() });
export type ReceiptCostView = z.infer<typeof receiptCostViewSchema>;

/**
 * Costs travel beside the rows, never inside them: a row is what the correction
 * record on the device keeps, and an amount must never reach it.
 */
export const receiptHistoryPageSchema = z.strictObject({
  scope: receivingScopeSchema,
  permissions: z.strictObject({ canReceive: z.boolean(), canCorrect: z.boolean(), canReplace: z.boolean() }),
  rows: z.array(historyRowSchema),
  /** For receipts on this page that were replaced: the receipt that replaced each one. */
  replacements: z.array(z.strictObject({ receiptId: receivingId, replacedBy: receivingId })),
  nextCursor: z.string().min(1).max(400).nullable(),
  /** Absent for a person who may not see costs. Null when they may, but the costs could not be read. */
  costs: z.array(receiptCostViewSchema).nullable().optional(),
  /** Absent when nothing on this page was corrected. Null when something was, but who corrected it and why could not be read. */
  corrections: receiptCorrectionsSchema.nullable().optional(),
});
export type ReceiptHistoryPage = z.infer<typeof receiptHistoryPageSchema>;

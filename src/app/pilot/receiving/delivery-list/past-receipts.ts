import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { ALL_RECEIPTS, HISTORY_WINES_MAX } from "@/domains/pilot/receiving/history-page";
import type { ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { loadReceiptHistory } from "../history-api";

/** One request's wines with more pages than this count as unreadable: 10,000 receipts. A shortened answer would look like "never received before". */
export const PAST_PAGES_MAX = 200;

/** The wines chosen for these rows, each once. */
export function winesOf(rows: readonly DeliveryRow[]): string[] {
  return [...new Set(rows.flatMap((row) => row.candidate ? [row.candidate.packageId.toLowerCase()] : []))];
}

/** Every receipt of up to `HISTORY_WINES_MAX` wines, page by page. Throws on any answer that may leave one out. */
async function readToTheEnd(scope: ReceivingScope, packageIds: readonly string[]): Promise<ReceiptHistoryRow[]> {
  const asked = new Set(packageIds), receipts = new Set<string>(), cursors = new Set<string>(), rows: ReceiptHistoryRow[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < PAST_PAGES_MAX; page += 1) {
    const answer = await loadReceiptHistory(scope, undefined, { filter: { ...ALL_RECEIPTS, packageIds }, cursor });
    const own = new Set(answer.rows.map((row) => row.receiptId));
    // A cursor is only given when an older receipt exists, so an empty page behind one is a right that was lost.
    if (cursor && !own.size) throw new Error("past_receipts_incomplete");
    // A receipt keeps all its wines, so one of them must have been asked for. If none was, the server did not apply the list.
    const matching = new Set(answer.rows.filter((row) => asked.has(row.packageId.toLowerCase())).map((row) => row.receiptId));
    if ([...own].some((receiptId) => receipts.has(receiptId) || !matching.has(receiptId))) throw new Error("past_receipts_mismatch");
    for (const receiptId of own) receipts.add(receiptId);
    rows.push(...answer.rows);
    if (answer.nextCursor === null) return rows;
    if (cursors.has(answer.nextCursor)) throw new Error("past_receipts_repeated");
    cursors.add(answer.nextCursor); cursor = answer.nextCursor;
  }
  throw new Error("past_receipts_too_many");
}

/**
 * Every past receipt that holds one of these wines, however old, or null when they can't all be read. Never a part of
 * them: a missing receipt would look like a delivery that never came. More wines than one request takes are asked for
 * side by side.
 */
export async function loadWineReceipts(scope: ReceivingScope, packageIds: readonly string[]): Promise<ReceiptHistoryRow[] | null> {
  const wines = [...new Set(packageIds.map((packageId) => packageId.toLowerCase()))], parts: string[][] = [];
  for (let from = 0; from < wines.length; from += HISTORY_WINES_MAX) parts.push(wines.slice(from, from + HISTORY_WINES_MAX));
  try {
    const answers = await Promise.all(parts.map((part) => readToTheEnd(scope, part)));
    // A receipt with wines from two parts comes back in both.
    return [...new Map(answers.flat().map((row) => [`${row.receiptId}:${row.packageId}`, row])).values()];
  } catch { return null; }
}

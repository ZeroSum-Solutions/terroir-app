import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { ALL_RECEIPTS, HISTORY_SEARCH_MAX, HISTORY_SEARCH_WORDS } from "@/domains/pilot/receiving/history-page";
import type { ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { loadReceiptHistory } from "../history-api";
import { invoiceKey } from "./repeat-invoice";

/** More pages than this and the history counts as unreadable. A shortened one would look like "never received before". */
export const PAST_PAGES_MAX = 100;

/**
 * A search that finds every spelling of an invoice number the repeat warning treats as the same. The words are the ones
 * all those spellings hold, so it may find too much but not too little: words are only ever left out, never cut.
 */
export function invoiceSearch(sourceRef: string): string {
  const words = invoiceKey(sourceRef).split(" ").filter((word) => /^[a-z0-9]+$/.test(word)).sort((a, b) => b.length - a.length);
  const kept: string[] = [];
  for (const word of words) {
    if (kept.length < HISTORY_SEARCH_WORDS && [...kept, word].join(" ").length <= HISTORY_SEARCH_MAX) kept.push(word);
  }
  return kept.join(" ");
}

/**
 * Past receipts to the last page, or null when they can't all be read. With `sourceRefs`, only the receipts that may be
 * under one of those invoice numbers; without, every receipt of the venue. The server gives one page at a time.
 */
export async function loadPastReceipts(scope: ReceivingScope, sourceRefs?: readonly string[]): Promise<ReceiptHistoryRow[] | null> {
  const wanted = new Set(sourceRefs ? sourceRefs.map(invoiceSearch) : [""]);
  const searches = wanted.has("") ? [""] : [...wanted], found = new Map<string, ReceiptHistoryRow>();
  let pages = 0;
  try {
    for (const search of searches) {
      let cursor: string | null = null;
      do {
        if (pages === PAST_PAGES_MAX) return null;
        pages += 1;
        const page = await loadReceiptHistory(scope, undefined, { filter: { ...ALL_RECEIPTS, search }, cursor });
        for (const row of page.rows) found.set(`${row.receiptId}:${row.packageId}`, row);
        cursor = page.nextCursor;
      } while (cursor);
    }
    return [...found.values()];
  } catch { return null; }
}

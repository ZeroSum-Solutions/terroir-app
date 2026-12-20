/**
 * Keyset paging over the database stock summary (`pilot_stock_summary`,
 * migration 0174). Pure: the page read is passed in, so the rules can be
 * tested without a database.
 *
 * Every page reports the summary's total row count and a fingerprint of the
 * whole summary as of that page's statement. A read is accepted only when every
 * page reports the same total and fingerprint, the keys rise strictly, each
 * page's `next` is its last key, and the rows add up to the total. A changed
 * total or fingerprint means stock moved between pages: the read is discarded
 * and tried once more, then reported inconsistent. Anything else that does not
 * fit is a broken cursor, never a shorter answer.
 */

/** The largest page the database function accepts; it refuses a larger limit instead of truncating. */
export const SUMMARY_PAGE_LIMIT = 500;
/** Rows above this are refused, the same bound the full reader keeps on bottles. */
export const SUMMARY_MAX_ROWS = 10_000;

export type SummaryPage<R extends { key: string }> = {
  rows: readonly R[];
  next: string | null;
  total: number;
  fingerprint: string;
};

export type SummaryPageRead<R extends { key: string }> = (after: string | null, limit: number) => Promise<SummaryPage<R>>;

export type SummaryPaging = { limit?: number; maxRows?: number; attempts?: number };

/** One pass over every page, or null when the summary changed between pages. */
async function onePass<R extends { key: string }>(read: SummaryPageRead<R>, limit: number, maxRows: number): Promise<R[] | null> {
  const rows: R[] = [];
  let after: string | null = null;
  let first: { total: number; fingerprint: string } | undefined;
  let last: string | undefined;
  for (;;) {
    const page: SummaryPage<R> = await read(after, limit);
    if (!Number.isSafeInteger(page.total) || page.total < 0) throw new Error("stock_cursor_invalid");
    if (first === undefined) {
      first = { total: page.total, fingerprint: page.fingerprint };
      if (page.total > maxRows) throw new Error("stock_projection_too_large");
    } else if (page.total !== first.total || page.fingerprint !== first.fingerprint) {
      return null;
    }
    if (page.rows.length > limit) throw new Error("stock_cursor_invalid");
    for (const row of page.rows) {
      // Keys are ASCII, so string order is the database's "C" collation order.
      if (last !== undefined && !(row.key > last)) throw new Error("stock_cursor_invalid");
      last = row.key;
      rows.push(row);
    }
    if (rows.length > first.total) throw new Error("stock_cursor_invalid");
    if (page.next === null) {
      if (rows.length !== first.total) throw new Error("stock_cursor_invalid");
      return rows;
    }
    if (page.rows.length !== limit || page.next !== last) throw new Error("stock_cursor_invalid");
    after = page.next;
  }
}

/** Every row of the summary from one moment, in key order. */
export async function collectSummary<R extends { key: string }>(read: SummaryPageRead<R>, paging: SummaryPaging = {}): Promise<R[]> {
  const limit = paging.limit ?? SUMMARY_PAGE_LIMIT;
  const maxRows = paging.maxRows ?? SUMMARY_MAX_ROWS;
  const attempts = paging.attempts ?? 2;
  if (!Number.isInteger(limit) || limit < 1 || limit > SUMMARY_PAGE_LIMIT) throw new Error("stock_summary_limit_invalid");
  for (let attempt = 0; attempt < attempts; attempt++) {
    const rows = await onePass(read, limit, maxRows);
    if (rows !== null) return rows;
  }
  throw new Error("stock_read_inconsistent");
}

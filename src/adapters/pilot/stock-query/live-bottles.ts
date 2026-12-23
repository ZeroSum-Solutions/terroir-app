import { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { STOCK_ROW_CAP, StockTooLargeError } from "@/domains/custody/stock-read";

/** The function is not in this database yet, or the schema cache is stale. */
export const MISSING_FUNCTION = new Set(["42883", "PGRST202"]);

const LIVE_PAGE_LIMIT = 1000;
const pageSchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())).max(LIVE_PAGE_LIMIT),
  next: custodyId.nullable(),
  count: z.number().int().min(0).nullable(),
});

/**
 * The venue's sealed and open bottles from `pilot_stock_live_bottles` (migration 0186), which checks the
 * caller's access once a page instead of once a bottle and shows the rows of `pilot_stock_bottles`. The first
 * page also counts, up to one past the cap, so a venue that is too large is refused before the rest is read.
 * `next` is the last bottle looked at, not the last shown: a page can be empty (its bottles are at a place
 * that is switched off) with more to follow. Returns null when the function is missing, so the caller reads
 * the view instead; every other failure throws.
 */
export async function readLiveBottlePages(client: ReceivingDb, scope: CustodyScope): Promise<unknown[] | null> {
  const rows: unknown[] = [];
  let cursor: string | null = null;
  for (;;) {
    const { data, error } = await client.rpc("pilot_stock_live_bottles", { p_business_id: scope.tenantId, p_venue_id: scope.venueId,
      p_after: cursor, p_limit: LIVE_PAGE_LIMIT, p_count_to: cursor === null ? STOCK_ROW_CAP : null });
    if (error && cursor === null && MISSING_FUNCTION.has(String((error as { code?: unknown }).code))) return null;
    if (error) throw new Error("stock_read_unavailable", { cause: error });
    const page = pageSchema.safeParse(data);
    if (!page.success || (cursor === null && page.data.count === null)) throw new Error("stock_read_unavailable", { cause: page.error });
    rows.push(...page.data.rows);
    // The count is of one moment; bottles received while the pages are read still may not pass the cap.
    if ((page.data.count ?? 0) > STOCK_ROW_CAP || rows.length > STOCK_ROW_CAP) throw new StockTooLargeError();
    const { next } = page.data;
    if (next === null) return rows;
    if (cursor !== null && next <= cursor) throw new Error("stock_cursor_invalid");
    cursor = next;
  }
}

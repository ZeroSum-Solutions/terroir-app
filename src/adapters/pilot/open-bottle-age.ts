import { z } from "zod";

import { historyTimeSchema } from "@/domains/custody/bottle-history";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { BottleOpening } from "@/domains/custody/open-bottle-age";
import { readPhysicalStock } from "./physical-stock";
import type { ReceivingDb } from "./receiving-catalog";
import { readStockSummary, type StockSummaryRead } from "./stock-query/stock-summary";

export class OpenBottleAgeError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "OpenBottleAgeError";
  }
}

const PAGE_SIZE = 1000;
/** Bottle ids per request, so the filter stays well inside the length a URL may have. */
const CHUNK_SIZE = 100;
const MAX_EVENTS = 10_000;

const openEventSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, bottle_id: custodyId,
  event_kind: z.literal("open"), occurred_at: historyTimeSchema,
});

/** The venue's stock from the bounded summary, or from the full read where the summary is not installed. */
export async function readVenueStock(client: ReceivingDb, scope: CustodyScope, now: () => Date = () => new Date()): Promise<StockSummaryRead> {
  return await readStockSummary(client, scope, now) ?? await readPhysicalStock(client, scope, now);
}

/**
 * When each of these bottles was opened, from the ledger's `open` events, on the caller's own
 * session. Pours, waste, counts, moves and undos never change an opening: the ledger opens a
 * bottle once and cannot undo that. A bottle with no event comes back with `openedAt: null`. A row
 * for another business, venue or bottle fails the whole read instead of being skipped.
 */
export async function readBottleOpenings(client: ReceivingDb, scope: CustodyScope, bottleIds: readonly string[]): Promise<BottleOpening[]> {
  const ids = [...new Set(bottleIds)];
  const opened = new Map<string, string>();
  let read = 0;
  for (let start = 0; start < ids.length; start += CHUNK_SIZE) {
    const chunk = ids.slice(start, start + CHUNK_SIZE);
    const asked = new Set(chunk);
    let cursor: string | undefined;
    for (;;) {
      let query = client.from("physical_stock_events")
        .select("id,owner_tenant_id,venue_id,bottle_id,event_kind,occurred_at")
        .eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId).eq("event_kind", "open")
        .in("bottle_id", chunk).order("id").range(0, PAGE_SIZE - 1);
      if (cursor) query = query.gt("id", cursor);
      const { data, error } = await query;
      const rows = z.array(openEventSchema).safeParse(data);
      if (error || !rows.success) throw new OpenBottleAgeError("open_age_read_unavailable");
      read += rows.data.length;
      if (read > MAX_EVENTS) throw new OpenBottleAgeError("open_age_limit_exceeded");
      // A short page is not an end marker: a hosted row cap below the page size would cut it silently.
      if (rows.data.length === 0) break;
      for (const row of rows.data) {
        if (row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId || !asked.has(row.bottle_id)) {
          throw new OpenBottleAgeError("open_age_scope_mismatch");
        }
        if (cursor && row.id <= cursor) throw new OpenBottleAgeError("open_age_cursor_invalid");
        cursor = row.id;
        const known = opened.get(row.bottle_id);
        if (known === undefined || Date.parse(row.occurred_at) > Date.parse(known)) opened.set(row.bottle_id, row.occurred_at);
      }
    }
  }
  return ids.map((bottleId) => ({ bottleId, openedAt: opened.get(bottleId) ?? null }));
}

/** Openings for every bottle that is open at the venue now, empty ones included. */
export async function readOpenBottleOpenings(client: ReceivingDb, scope: CustodyScope): Promise<BottleOpening[]> {
  const stock = await readVenueStock(client, scope);
  return readBottleOpenings(client, scope, stock.bottles.filter((row) => row.bottle.status === "open").map((row) => row.bottle.bottleId));
}

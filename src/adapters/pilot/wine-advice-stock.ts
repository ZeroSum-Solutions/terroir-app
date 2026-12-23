import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { adviceId, type AdviceScope } from "@/domains/pilot/advice/contract";
import { DiscoverTooLargeError } from "@/domains/pilot/advice/limits";

export type Filter = readonly [column: string, value: string];
type PageOptions = { secondaryKey?: string; filters?: readonly Filter[]; /** Reads only these packages. */ packageIds?: readonly string[]; /** A column that must be above zero. */ above0?: string };

const MAX_ROWS = 10_000;
/** Every row of one table in this scope, a page at a time. */
export async function pages(client: ReceivingDb, table: string, columns: string, key: string, scope: AdviceScope, options: PageOptions = {}): Promise<unknown[]> {
  const { secondaryKey, filters = [], packageIds, above0 } = options;
  const rows: unknown[] = []; let cursor: string | undefined; let secondaryCursor: string | undefined;
  for (;;) {
    let q = client.from(table).select(columns).eq("owner_tenant_id", scope.tenantId);
    q = scope.venueId === null ? q.is("venue_id", null) : q.eq("venue_id", scope.venueId);
    for (const [column, value] of filters) q = q.eq(column, value);
    if (packageIds) q = q.in("package_id", [...packageIds]);
    if (above0) q = q.gt(above0, 0);
    q = q.order(key); if (secondaryKey) q = q.order(secondaryKey); q = q.range(0, 999);
    if (cursor) q = secondaryKey ? q.or(`${key}.gt.${cursor},and(${key}.eq.${cursor},${secondaryKey}.gt.${secondaryCursor})`) : q.gt(key, cursor);
    const { data, error } = await q;
    if (error || !Array.isArray(data)) throw new Error("advice_read_unavailable");
    if (rows.length + data.length > MAX_ROWS) throw new DiscoverTooLargeError();
    rows.push(...data); if (data.length === 0) return rows; // a short page is not an end marker under a hosted row cap
    const last = z.record(z.string(), z.unknown()).parse(data[data.length - 1]); const next = adviceId.parse(last[key]); const nextSecondary = secondaryKey ? adviceId.parse(last[secondaryKey]) : undefined;
    if (cursor && (next < cursor || next === cursor && (!secondaryKey || nextSecondary! <= secondaryCursor!))) throw new Error("advice_cursor_invalid");
    cursor = next; secondaryCursor = nextSecondary;
  }
}

type StockRows = { lots: unknown[]; bottles: unknown[] };
/** The most times stock is read while waiting for two reads in a row to agree. */
const MAX_READS = 4;
/** What the counts rest on. A pour changes how full a bottle is and not how many there are, so it doesn't count as a change. */
function countsOf({ lots, bottles }: StockRows): string {
  const part = (row: unknown, column: string) => (row as Record<string, unknown> | null)?.[column];
  return JSON.stringify([lots.map(r => [part(r, "lot_id"), part(r, "custody_location_id"), part(r, "package_count")]), bottles.map(r => part(r, "bottle_id"))]);
}

/**
 * Sealed counts and open bottles that were true at the same moment. They come from two views with no shared snapshot,
 * and opening a bottle moves it from one to the other, so one read of each could count it twice or not at all.
 * When two full reads in a row agree, neither side changed between them, so the pair is one real state of the stock.
 */
export async function readSettledStock(client: ReceivingDb, scope: AdviceScope, packageId: string | null): Promise<StockRows> {
  const onlyIn = (column: string): Filter[] => packageId === null ? [] : [[column, packageId]];
  const read = async (): Promise<StockRows> => {
    const [lots, bottles] = await Promise.all([
      // The lot view has no package column of its own; the package is part of its identity snapshot.
      pages(client, "pilot_stock_lots", "lot_id,owner_tenant_id,venue_id,custody_location_id,package_count,identity_snapshot", "lot_id", scope, { secondaryKey: "custody_location_id", filters: onlyIn("identity_snapshot->>package_id") }),
      pages(client, "pilot_stock_bottles", "bottle_id,owner_tenant_id,venue_id,package_id,status,remaining_ml,identity_snapshot", "bottle_id", scope, { filters: [["status", "open"], ...onlyIn("package_id")], above0: "remaining_ml" }),
    ]);
    return { lots, bottles };
  };
  let previous = await read();
  for (let reads = 1; reads < MAX_READS; reads++) {
    const next = await read();
    if (countsOf(next) === countsOf(previous)) return next;
    previous = next;
  }
  throw new Error("advice_stock_changing");
}

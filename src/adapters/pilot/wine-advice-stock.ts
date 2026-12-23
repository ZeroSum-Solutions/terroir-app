import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { adviceId, type AdviceScope } from "@/domains/pilot/advice/contract";
import { DiscoverTooLargeError } from "@/domains/pilot/advice/limits";

export type Filter = readonly [column: string, value: string];
type PageOptions = { secondaryKey?: string; filters?: readonly Filter[]; /** Reads only these packages. */ packageIds?: readonly string[]; /** A column that must be above zero. */ above0?: string; /** Rows still allowed across several reads that share one limit. */ budget?: { left: number } };

const MAX_ROWS = 10_000;
/** Every row of one table in this scope, a page at a time. */
export async function pages(client: ReceivingDb, table: string, columns: string, key: string, scope: AdviceScope, options: PageOptions = {}): Promise<unknown[]> {
  const { secondaryKey, filters = [], packageIds, above0, budget } = options;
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
    if (budget && (budget.left -= data.length) < 0) throw new DiscoverTooLargeError();
    rows.push(...data); if (data.length === 0) return rows; // a short page is not an end marker under a hosted row cap
    const last = z.record(z.string(), z.unknown()).parse(data[data.length - 1]); const next = adviceId.parse(last[key]); const nextSecondary = secondaryKey ? adviceId.parse(last[secondaryKey]) : undefined;
    if (cursor && (next < cursor || next === cursor && (!secondaryKey || nextSecondary! <= secondaryCursor!))) throw new Error("advice_cursor_invalid");
    cursor = next; secondaryCursor = nextSecondary;
  }
}

type StockRows = { lots: unknown[]; bottles: unknown[] };
/** The most times the sealed counts are read while waiting for two in a row to agree. */
const MAX_READS = 4;
/** Every change to a sealed count moves its version forward, so a count that went away and came back still reads as changed. */
function sealedState(lots: unknown[]): string {
  return JSON.stringify(lots.map(row => { const r = z.object({ lot_id: adviceId, custody_location_id: adviceId, package_count: z.number(), posting_version: z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]{0,18}$/)]) }).parse(row); return [r.lot_id, r.custody_location_id, r.package_count, r.posting_version]; }));
}

/**
 * Sealed counts, and the open bottles read while those counts held still. The two views share no snapshot, and opening
 * a bottle moves it from one to the other, so open bottles are read between two reads of the sealed counts and kept only
 * when no sealed count changed in between. Every opening changes a sealed count, so no bottle is counted twice or missed
 * by being opened. This is not a snapshot: a bottle finished during the read may still be counted as open, and a lot
 * received and used up entirely between the two reads is not seen, because the view hides a lot with none left.
 */
export async function readSettledStock(client: ReceivingDb, scope: AdviceScope, packageId: string | null): Promise<StockRows> {
  const onlyIn: Filter[] = packageId === null ? [] : [["package_id", packageId]];
  const readLots = () => pages(client, "stock_cellar", "lot_id,owner_tenant_id,venue_id,custody_location_id,package_count,posting_version,identity_snapshot", "lot_id", scope, { secondaryKey: "custody_location_id", filters: onlyIn });
  let before = await readLots();
  for (let reads = 1; reads < MAX_READS; reads++) {
    const bottles = await pages(client, "pilot_stock_bottles", "bottle_id,owner_tenant_id,venue_id,package_id,status,remaining_ml,identity_snapshot", "bottle_id", scope, { filters: [["status", "open"], ...onlyIn], above0: "remaining_ml" });
    const lots = await readLots();
    if (sealedState(lots) === sealedState(before)) return { lots, bottles };
    before = lots;
  }
  throw new Error("advice_stock_changing");
}

import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { adviceId, type AdviceScope } from "@/domains/pilot/advice/contract";
import { DiscoverTooLargeError } from "@/domains/pilot/advice/limits";

export type Filter = readonly [column: string, value: string];
type PageOptions = { secondaryKey?: string; filters?: readonly Filter[]; /** Reads only these packages. */ packageIds?: readonly string[]; /** A column that must be above zero. */ above0?: string; /** Rows still allowed across several reads that share one limit. */ budget?: { left: number };
  /** Where the venue is, for a table that only names it through another. */ venueColumn?: string; /** Reads only rows with one of these values. */ oneOf?: readonly [column: string, values: readonly string[]]; maxRows?: number };

const MAX_ROWS = 10_000;
/** Every row of one table in this scope, a page at a time. */
export async function pages(client: ReceivingDb, table: string, columns: string, key: string, scope: AdviceScope, options: PageOptions = {}): Promise<unknown[]> {
  const { secondaryKey, filters = [], packageIds, above0, budget, venueColumn = "venue_id", oneOf, maxRows = MAX_ROWS } = options;
  const rows: unknown[] = []; let cursor: string | undefined; let secondaryCursor: string | undefined;
  for (;;) {
    let q = client.from(table).select(columns).eq("owner_tenant_id", scope.tenantId);
    q = scope.venueId === null ? q.is(venueColumn, null) : q.eq(venueColumn, scope.venueId);
    for (const [column, value] of filters) q = q.eq(column, value);
    if (packageIds) q = q.in("package_id", [...packageIds]);
    if (oneOf) q = q.in(oneOf[0], [...oneOf[1]]);
    if (above0) q = q.gt(above0, 0);
    q = q.order(key); if (secondaryKey) q = q.order(secondaryKey); q = q.range(0, 999);
    if (cursor) q = secondaryKey ? q.or(`${key}.gt.${cursor},and(${key}.eq.${cursor},${secondaryKey}.gt.${secondaryCursor})`) : q.gt(key, cursor);
    const { data, error } = await q;
    if (error || !Array.isArray(data)) throw new Error("advice_read_unavailable");
    if (rows.length + data.length > maxRows) throw new DiscoverTooLargeError();
    if (budget && (budget.left -= data.length) < 0) throw new DiscoverTooLargeError();
    rows.push(...data); if (data.length === 0) return rows; // a short page is not an end marker under a hosted row cap
    const last = z.record(z.string(), z.unknown()).parse(data[data.length - 1]); const next = adviceId.parse(last[key]); const nextSecondary = secondaryKey ? adviceId.parse(last[secondaryKey]) : undefined;
    if (cursor && (next < cursor || next === cursor && (!secondaryKey || nextSecondary! <= secondaryCursor!))) throw new Error("advice_cursor_invalid");
    cursor = next; secondaryCursor = nextSecondary;
  }
}

type StockRows = { lots: unknown[]; bottles: unknown[] };
/** The most times the stock is read while waiting for a read that nothing changed under. */
const MAX_READS = 3;
/** What a bottle can be counted from: sealed packages, opened packages, and the wine left in opened ones. */
const COUNTED = ["available_sealed", "opened_packages", "opened_volume"] as const;
/** One row for each lot, place and kind that ever held stock. An empty one stays, so this has a limit of its own. */
const MAX_VERSIONS = MAX_ROWS * COUNTED.length;
/** The access every other row is seen through. Access given back is a new grant. */
const grantsSchema = z.array(z.object({ id: adviceId }));
const versionSchema = z.object({ lot_id: adviceId, account_id: adviceId, posting_version: z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]{0,18}$/)]) });

/**
 * Sealed counts and open bottles that were all true at one moment. They come from two views, a page at a time, and
 * share no snapshot, so they are read between two reads of the ledger's versions and kept only when no version moved.
 *
 * Every receipt, opening, pour, count, move and write-off that changes what is counted here moves the version of the
 * balance it changes, in the same transaction. A balance is never removed, also when nothing is left, so a lot that
 * filled and emptied in between still shows. A stock that keeps moving is refused, never guessed.
 *
 * The member's own grants are read with the versions: while access is away every table looks empty, which is no count.
 */
export async function readSettledStock(client: ReceivingDb, scope: AdviceScope, packageId: string | null): Promise<StockRows> {
  const onlyIn: Filter[] = packageId === null ? [] : [["package_id", packageId]];
  const readVersions = async () => {
    const [grants, rows] = await Promise.all([
      client.from("scope_grants").select("id").eq("actor_id", scope.actorId).eq("tenant_id", scope.tenantId).is("revoked_at", null).order("id"),
      pages(client, "stock_balances", "lot_id,account_id,posting_version,account:stock_accounts!inner(kind,location:custody_locations!inner(venue_id)),lot:stock_lots!inner(package_id)", "lot_id", scope, {
        secondaryKey: "account_id", venueColumn: "account.location.venue_id", oneOf: ["account.kind", COUNTED], filters: packageId === null ? [] : [["lot.package_id", packageId]], maxRows: MAX_VERSIONS,
      }),
    ]);
    const held = grantsSchema.safeParse(grants.data);
    if (grants.error || !held.success) throw new Error("advice_read_unavailable");
    return JSON.stringify([held.data.map(grant => grant.id), rows.map(row => { const r = versionSchema.parse(row); return [r.lot_id, r.account_id, String(r.posting_version)]; })]);
  };
  let before = await readVersions();
  for (let reads = 0; reads < MAX_READS; reads++) {
    const lots = await pages(client, "stock_cellar", "lot_id,owner_tenant_id,venue_id,custody_location_id,package_count,identity_snapshot", "lot_id", scope, { secondaryKey: "custody_location_id", filters: onlyIn });
    const bottles = await pages(client, "pilot_stock_bottles", "bottle_id,owner_tenant_id,venue_id,package_id,status,remaining_ml,identity_snapshot", "bottle_id", scope, { filters: [["status", "open"], ...onlyIn], above0: "remaining_ml" });
    const after = await readVersions();
    if (after === before) return { lots, bottles };
    before = after;
  }
  throw new Error("advice_stock_changing");
}

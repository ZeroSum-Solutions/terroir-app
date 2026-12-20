import { z } from "zod";

import { projectPhysicalLot, projectPhysicalStockRow } from "@/adapters/pilot/physical-stock";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { assembleBottles, collectSummary, materializedByLot, SUMMARY_PAGE_LIMIT, type SummaryGroup } from "@/domains/analytics/stock";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { stockObservationSchema, type LocatedBottle, type StockLot, type StockObservation } from "@/domains/custody/stock-read";

/** The function is not there (no migration 0174 yet, or the schema cache is stale): the caller keeps the full read. */
const SUMMARY_MISSING = new Set(["42883", "PGRST202"]);

const rowSchema = z.object({ key: z.string().min(1).max(200), kind: z.enum(["lot", "open", "group"]) }).passthrough();
const pageSchema = z.strictObject({
  rows: z.array(rowSchema).max(SUMMARY_PAGE_LIMIT),
  next: z.string().min(1).max(200).nullable(),
  total: z.number().int().min(0),
  fingerprint: z.string().max(64),
});
type SummaryRow = z.infer<typeof rowSchema>;

const lotExtraSchema = z.object({
  lot_id: custodyId, account_id: custodyId, lot_package_id: custodyId, line_package_id: custodyId,
  package_volume_ml: z.number(), line_volume_ml: z.number(), identity_snapshot: z.object({ package_id: custodyId }).passthrough(),
});
const groupExtraSchema = z.object({ bottles: z.number().int().min(1) });

class SummaryMissing extends Error {}

export type StockSummaryRead = { bottles: LocatedBottle[]; lots: StockLot[]; observation: StockObservation };

/** One page from `pilot_stock_summary`, parsed at the boundary. */
async function readPage(client: ReceivingDb, scope: CustodyScope, after: string | null, limit: number) {
  const { data, error } = await client.rpc("pilot_stock_summary", {
    p_business_id: scope.tenantId, p_venue_id: scope.venueId, p_after: after as string, p_limit: limit,
  });
  if (error) {
    if (after === null && SUMMARY_MISSING.has(String((error as { code?: unknown }).code))) throw new SummaryMissing();
    throw new Error("stock_read_unavailable", { cause: error });
  }
  const parsed = pageSchema.safeParse(data);
  if (!parsed.success) throw new Error("stock_read_unavailable", { cause: parsed.error });
  return parsed.data;
}

/** A balance row checked the way the full reader checks its joined chain, then projected by the same function. */
function projectLot(row: SummaryRow, scope: CustodyScope, materialized: ReadonlyMap<string, number>): StockLot {
  const lot = lotExtraSchema.parse(row);
  if (row.key !== `1:${lot.lot_id}:${lot.account_id}` || lot.lot_package_id !== lot.line_package_id
    || lot.package_volume_ml !== lot.line_volume_ml || lot.identity_snapshot.package_id !== lot.lot_package_id) {
    throw new Error("stock_scope_mismatch");
  }
  return projectPhysicalLot({ ...row, materialized_count: materialized.get(lot.lot_id) ?? 0 }, scope);
}

/** A bottle row projected by the full reader's own function; its key must name the same bottle or group. */
function projectBottle(row: SummaryRow, scope: CustodyScope): LocatedBottle {
  const located = projectPhysicalStockRow(row, scope);
  const { bottle } = located;
  const key = row.kind === "open"
    ? `2:${bottle.bottleId}`
    : `3:${bottle.lotId}:${located.custodyLocationId}:${bottle.status}`;
  if (row.key !== key || (row.kind === "open") !== (bottle.status === "open")) throw new Error("stock_cursor_invalid");
  return located;
}

/**
 * The venue's stock from the bounded database summary (migration 0174): a
 * SECURITY INVOKER function, so the caller's row policies apply. It returns the
 * same lots and, for the agent tools, an equivalent bottle list (see
 * `assembleBottles`) in at most a few pages, however many bottles the venue
 * holds. Returns null when the function is missing, so the caller can use the
 * full read instead; every other failure throws.
 */
export async function readStockSummary(client: ReceivingDb, scope: CustodyScope, now: () => Date = () => new Date()): Promise<StockSummaryRead | null> {
  const startedAt = now().toISOString();
  let rows: SummaryRow[];
  try {
    rows = await collectSummary((after, limit) => readPage(client, scope, after, limit));
  } catch (error) {
    if (error instanceof SummaryMissing) return null;
    throw error;
  }
  const opens: Keyed[] = [];
  const groups: SummaryGroup<Keyed>[] = [];
  const lotRows: SummaryRow[] = [];
  for (const row of rows) {
    if (row.kind === "lot") lotRows.push(row);
    else if (row.kind === "open") opens.push(keyed(projectBottle(row, scope)));
    else groups.push({ bottles: groupExtraSchema.parse(row).bottles, representative: keyed(projectBottle(row, scope)) });
  }
  const materialized = materializedByLot(opens, groups);
  const lots = lotRows.map((row) => projectLot(row, scope, materialized));
  const slots = lots.map((lot) => ({ lotId: lot.lotId, locationId: lot.custodyLocationId, packageCount: lot.packageCount }));
  const bottles = assembleBottles(slots, opens, groups).map(({ located }) => located);
  return { bottles, lots, observation: stockObservationSchema.parse({ startedAt, completedAt: now().toISOString(), consistency: "multiquery" }) };
}

/** The sort and slot keys the pure assembly reads, beside the projected bottle. */
type Keyed = ReturnType<typeof keyed>;
function keyed(located: LocatedBottle) {
  return { located, bottleId: located.bottle.bottleId, lotId: located.bottle.lotId, locationId: located.custodyLocationId,
    status: located.bottle.status };
}

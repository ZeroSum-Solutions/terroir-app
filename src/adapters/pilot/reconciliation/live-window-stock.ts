import { z } from "zod";

import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { micros } from "@/domains/pilot/reconciliation/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { parseInstant, type PackageCount } from "./live-window-assemble";
import { EVENT_COLUMNS, MAX_ROWS_PER_TABLE, PAGE_SIZE, readScopedPages } from "./live-window-read-pages";
import type { LotReceipt } from "./live-window-receipts";
import { eventRowSchema, ReconciliationReadError, type PhysicalEventRow } from "./live-window-schemas";

/**
 * What the records say was in stock at a past instant, place by place. Two counts that both
 * miss the same bottles agree with each other, so only the records can show the gap. The
 * answer is today's stock with every later change taken back. Lots emptied long ago need no
 * reading at all, and bottles nobody has set up for counting yet are still seen.
 */

const CHANGE_KINDS = ["open", "close", "move", "sealed_count"] as const;
/** Only a read of a count from long ago comes near this; the newest count has almost nothing after it. */
const MAX_LATER_CHANGES = 50_000;
const isChange = (kind: string) => (CHANGE_KINDS as readonly string[]).includes(kind);

const cellarRowSchema = z.object({
  lot_id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId,
  custody_location_id: custodyId, package_count: z.number().int().min(0),
});
const openBottleSchema = z.object({
  bottle_id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, lot_id: custodyId,
});
export type CellarRow = z.infer<typeof cellarRowSchema>;
export type OpenBottleRow = z.infer<typeof openBottleSchema>;

/** Sealed packages keyed `lot:place`, or `lot` alone when the place is not known, and open bottles. */
export type HeldStock = { sealed: Map<string, number>; openBottles: Set<string> };
/** Null when a record needed for the answer cannot be read. */
export type StockRecord = (lot: LotReceipt, atMicros: bigint) => HeldStock | null;

const packages = z.object({ packageCount: z.number() });
const place = z.object({ custodyLocationId: z.string().min(1) });

/** `events` must hold every change from the earliest instant asked about until now. */
export function buildStockRecord(
  cellar: readonly CellarRow[], openBottles: readonly OpenBottleRow[], events: readonly PhysicalEventRow[],
): StockRecord {
  const group = <T extends { lot_id: string }>(rows: readonly T[]) => {
    const out = new Map<string, T[]>();
    for (const row of rows) {
      const list = out.get(row.lot_id);
      if (list) list.push(row);
      else out.set(row.lot_id, [row]);
    }
    return out;
  };
  const cellarByLot = group(cellar);
  const openByLot = group(openBottles);
  const changesByLot = group([...new Map(events.filter((row) => isChange(row.event_kind)).map((row) => [row.id, row])).values()]);

  return (lot, atMicros) => {
    const sealed = new Map<string, number>();
    const held: HeldStock = { sealed, openBottles: new Set() };
    if (lot.receivedMicros > atMicros || (lot.reversedMicros !== null && lot.reversedMicros <= atMicros)) return held;
    const keyOf = (locationId?: string) => (locationId ? `${lot.lotId}:${locationId}` : lot.lotId);
    const add = (key: string, count: number) => sealed.set(key, (sealed.get(key) ?? 0) + count);

    for (const row of cellarByLot.get(lot.lotId) ?? []) add(keyOf(row.custody_location_id), row.package_count);
    for (const row of openByLot.get(lot.lotId) ?? []) held.openBottles.add(row.bottle_id);
    if (lot.reversedMicros !== null) add(lot.lotId, lot.packages);
    const openedLater = new Set<string>();
    for (const row of changesByLot.get(lot.lotId) ?? []) {
      if (micros(parseInstant(row.occurred_at)) <= atMicros) continue;
      const here = keyOf(row.custody_location_id);
      if (row.event_kind === "open") {
        add(here, 1);
        if (row.bottle_id) openedLater.add(row.bottle_id);
      } else if (row.event_kind === "close") {
        if (row.bottle_id) held.openBottles.add(row.bottle_id);
      } else if (row.event_kind === "move") {
        const from = place.safeParse(row.before_state);
        if (!from.success) return null;
        add(here, -1);
        add(keyOf(from.data.custodyLocationId), 1);
      } else {
        const before = packages.safeParse(row.before_state);
        const after = packages.safeParse(row.after_state);
        if (!before.success || !after.success) return null;
        add(here, before.data.packageCount - after.data.packageCount);
      }
    }
    for (const bottleId of openedLater) held.openBottles.delete(bottleId);
    for (const [key, count] of sealed) if (count <= 0) sealed.delete(key);
    return held;
  };
}

/** True when some of the lot was still here, false when none was, null when the records cannot tell. */
export function isHeld(stock: StockRecord, lot: LotReceipt, atMicros: bigint): boolean | null {
  const held = stock(lot, atMicros);
  return held && (held.sealed.size > 0 || held.openBottles.size > 0);
}

function countCovers(count: PackageCount, held: HeldStock): boolean {
  const keys = [...count.sealedByKey.keys()];
  const hasKey = (key: string) => {
    const [lotId, locationId] = key.split(":");
    return count.sealedByKey.has(key) || count.sealedByKey.has(lotId)
      || (!locationId && keys.some((counted) => counted.startsWith(`${lotId}:`)));
  };
  return [...held.sealed.keys()].every(hasKey) && [...held.openBottles].every((id) => count.countedBottleIds.has(id));
}

/**
 * Whether a count left out stock the records place here at its own time. `unclear` when the
 * records cannot say: two counts that agree are no proof that nothing was missed.
 */
export function findUncountedStock(
  sides: readonly { count: PackageCount; atMicros: bigint }[], lots: readonly LotReceipt[], stock: StockRecord | null,
): "uncounted_stock" | "stock_unclear" | null {
  let unclear = false;
  for (const lot of lots) {
    for (const { count, atMicros } of sides) {
      if (lot.receivedMicros > atMicros || (lot.reversedMicros !== null && lot.reversedMicros <= atMicros)) continue;
      const held = stock?.(lot, atMicros) ?? null;
      if (held === null) unclear = true;
      else if (!countCovers(count, held)) return "uncounted_stock";
    }
  }
  return unclear ? "stock_unclear" : null;
}

/** One lot has a row for each place, so each page starts again at the last lot and drops repeats. */
async function readCellar(client: ReceivingDb, scope: CustodyScope): Promise<CellarRow[]> {
  const rows = new Map<string, CellarRow>();
  let lastLot: string | undefined;
  for (;;) {
    let query = client.from("stock_cellar").select("lot_id,owner_tenant_id,venue_id,custody_location_id,package_count")
      .eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId);
    if (lastLot) query = query.gte("lot_id", lastLot);
    const { data, error } = await query.order("lot_id").order("custody_location_id").range(0, PAGE_SIZE - 1);
    const parsed = z.array(cellarRowSchema).safeParse(data);
    if (error || !parsed.success) throw new ReconciliationReadError("reconciliation_read_unavailable");
    const before = rows.size;
    for (const row of parsed.data) {
      if (row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId) {
        throw new ReconciliationReadError("reconciliation_scope_mismatch");
      }
      rows.set(`${row.lot_id}:${row.custody_location_id}`, row);
    }
    if (rows.size > MAX_ROWS_PER_TABLE) throw new ReconciliationReadError("reconciliation_limit_exceeded");
    if (rows.size === before) return [...rows.values()];
    lastLot = parsed.data.at(-1)!.lot_id;
  }
}

/**
 * Reads today's stock, then the changes since the closing count. Null when there are too many
 * to read safely. Stock is read first: a bottle opened between the two reads is then counted as
 * held, which can only refuse a comparison, never show a wrong one.
 */
export async function readStockRecord(
  client: ReceivingDb, scope: CustodyScope, closingCutoff: string, history: readonly PhysicalEventRow[],
): Promise<StockRecord | null> {
  try {
    const [cellar, openBottles] = await Promise.all([
      readCellar(client, scope),
      readScopedPages(
        client, "pilot_stock_bottles", "bottle_id,owner_tenant_id,venue_id,lot_id", "bottle_id",
        openBottleSchema, scope, { eqFilter: { status: "open" } },
      ),
    ]);
    const later = await readScopedPages(client, "physical_stock_events", EVENT_COLUMNS, "id", eventRowSchema, scope, {
      inFilter: { column: "event_kind", values: CHANGE_KINDS },
      gteFilter: { column: "occurred_at", value: closingCutoff },
      maxRows: MAX_LATER_CHANGES,
    });
    return buildStockRecord(cellar, openBottles, [...history, ...later]);
  } catch (error) {
    if (error instanceof ReconciliationReadError && error.code === "reconciliation_limit_exceeded") return null;
    throw error;
  }
}

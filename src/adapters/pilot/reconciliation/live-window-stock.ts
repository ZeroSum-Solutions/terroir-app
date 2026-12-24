import { z } from "zod";

import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import { micros } from "@/domains/pilot/reconciliation/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { parseInstant, type PackageCount } from "./live-window-assemble";
import { bottleChange } from "./live-window-bottle-change";
import { EVENT_COLUMNS, MAX_ROWS_PER_TABLE, PAGE_SIZE, readScopedPages, type ScopedPageOptions } from "./live-window-read-pages";
import type { LotReceipt } from "./live-window-receipts";
import { eventRowSchema, ReconciliationReadError, type PhysicalEventRow } from "./live-window-schemas";

/**
 * What the records say was in stock at a past instant, place by place. Two counts that both
 * miss the same bottles agree with each other, so only the records can show the gap. The
 * answer is today's stock with every later change taken back. Lots emptied long ago need no
 * reading at all, and bottles nobody has set up for counting yet are still seen.
 */

/** Kinds that always change what is held. A pour or an undo does so only when it ends or returns a bottle. */
const CHANGE_KINDS = ["open", "close", "write_off", "move", "sealed_count"] as const;
/** Only a read of a count from long ago comes near this; the newest count has almost nothing after it. */
const MAX_LATER_CHANGES = 50_000;
const isChange = (row: PhysicalEventRow) =>
  (CHANGE_KINDS as readonly string[]).includes(row.event_kind) || bottleChange(row) !== null;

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

/** A counted delivery is set back to what was received, at its place, just before it is taken back. That record names the place. */
function takenBackFrom(lot: LotReceipt, later: readonly PhysicalEventRow[]): string | undefined {
  const last = later.filter((row) => row.event_kind === "sealed_count")
    .reduce<PhysicalEventRow | undefined>((newest, row) => (!newest || micros(parseInstant(row.occurred_at)) >= micros(parseInstant(newest.occurred_at)) ? row : newest), undefined);
  const after = packages.safeParse(last?.after_state);
  return after.success && after.data.packageCount === lot.packages ? last!.custody_location_id : undefined;
}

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
  const changesByLot = group([...new Map(events.filter(isChange).map((row) => [row.id, row])).values()]);

  return (lot, atMicros) => {
    const sealed = new Map<string, number>();
    const held: HeldStock = { sealed, openBottles: new Set() };
    if (lot.receivedMicros > atMicros || (lot.reversedMicros !== null && lot.reversedMicros <= atMicros)) return held;
    const keyOf = (locationId?: string) => (locationId ? `${lot.lotId}:${locationId}` : lot.lotId);
    const add = (key: string, count: number) => sealed.set(key, (sealed.get(key) ?? 0) + count);

    for (const row of cellarByLot.get(lot.lotId) ?? []) add(keyOf(row.custody_location_id), row.package_count);
    for (const row of openByLot.get(lot.lotId) ?? []) held.openBottles.add(row.bottle_id);
    const later = (changesByLot.get(lot.lotId) ?? []).filter((row) => micros(parseInstant(row.occurred_at)) > atMicros);
    const home = lot.reversedMicros === null ? undefined : takenBackFrom(lot, later);
    /** A lot taken back whole is held where it was received. Not knowing where, its bottles and counts are netted at no known place. */
    const placed = (here: string) => (lot.reversedMicros === null || home ? here : lot.lotId);
    if (lot.reversedMicros !== null) add(keyOf(home), lot.packages);
    // A bottle can end and come back, so its earliest later change says whether it was open.
    const firstLater = new Map<string, { at: bigint; wasOpen: boolean }>();
    for (const row of later) {
      const at = micros(parseInstant(row.occurred_at));
      const here = keyOf(row.custody_location_id);
      const change = bottleChange(row);
      if (change === "unclear") return null;
      if (change) {
        if (change.sealed) add(placed(here), -change.sealed);
        const known = row.bottle_id ? firstLater.get(row.bottle_id) : undefined;
        // Two changes at one instant: opening comes before closing.
        if (row.bottle_id && (!known || at < known.at || (at === known.at && !change.wasOpen))) {
          firstLater.set(row.bottle_id, { at, wasOpen: change.wasOpen });
        }
      } else if (row.event_kind === "move") {
        const from = place.safeParse(row.before_state);
        if (!from.success) return null;
        add(here, -1);
        add(keyOf(from.data.custodyLocationId), 1);
      } else {
        const before = packages.safeParse(row.before_state);
        const after = packages.safeParse(row.after_state);
        if (!before.success || !after.success) return null;
        add(placed(here), before.data.packageCount - after.data.packageCount);
      }
    }
    for (const [bottleId, { wasOpen }] of firstLater) {
      if (wasOpen) held.openBottles.add(bottleId);
      else held.openBottles.delete(bottleId);
    }
    // Less than nothing in a standing lot: it was corrected after the deliveries were read, so this read can't tell.
    if (lot.reversedMicros === null && [...sealed.values()].some((count) => count < 0)) return null;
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

/** Service goes on during a read. This many tries to see the stock and its changes stand still. */
const STEADY_TRIES = 3;

/**
 * Reads today's stock with the changes since the closing count. Null when there are too many to
 * read safely, or when stock kept changing. A bottle moved, counted or sold between the two reads
 * would be taken back from stock that never held it, and could hide a bottle both counts missed.
 * Stock events are only ever added, so the same ones before and after prove nothing came between.
 */
export async function readStockRecord(
  client: ReceivingDb, scope: CustodyScope, closingCutoff: string, history: readonly PhysicalEventRow[],
): Promise<StockRecord | null> {
  const readLater = (options: Pick<ScopedPageOptions, "eqFilter" | "inFilter">) =>
    readScopedPages(client, "physical_stock_events", EVENT_COLUMNS, "id", eventRowSchema, scope, {
      ...options, gteFilter: { column: "occurred_at", value: closingCutoff }, maxRows: MAX_LATER_CHANGES,
    });
  // Ordinary pours and their undos change nothing here and are many, so only the others are asked for.
  const readChanges = async () => (await Promise.all([
    readLater({ inFilter: { column: "event_kind", values: CHANGE_KINDS } }),
    readLater({ eqFilter: { event_kind: "pour", "before_state->>status": "sealed" } }),
    readLater({ eqFilter: { event_kind: "undo", "before_state->>status": "closed" } }),
  ])).flat();
  try {
    let before = await readChanges();
    for (let tries = 0; tries < STEADY_TRIES; tries += 1) {
      const [cellar, openBottles] = await Promise.all([
        readCellar(client, scope),
        readScopedPages(
          client, "pilot_stock_bottles", "bottle_id,owner_tenant_id,venue_id,lot_id", "bottle_id",
          openBottleSchema, scope, { eqFilter: { status: "open" } },
        ),
      ]);
      const after = await readChanges(), known = new Set(before.map((row) => row.id));
      if (after.every((row) => known.has(row.id))) return buildStockRecord(cellar, openBottles, [...history, ...after]);
      before = after;
    }
    return null;
  } catch (error) {
    if (error instanceof ReconciliationReadError && error.code === "reconciliation_limit_exceeded") return null;
    throw error;
  }
}

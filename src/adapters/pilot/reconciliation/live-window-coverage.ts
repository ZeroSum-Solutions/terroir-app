import { z } from "zod";

import { micros } from "@/domains/pilot/reconciliation/contract";
import { parseInstant, type PackageCount } from "./live-window-assemble";
import type { LotReceipt } from "./live-window-receipts";
import type { PhysicalEventRow } from "./live-window-schemas";

export type CoverageProblem = "missing_at_closing" | "missing_at_opening" | "empty_not_closed" | "received_not_counted" | "receipt_unclear"
  | "uncounted_stock" | "stock_unclear";

const UNAVAILABLE = "so expected stock and variance are unavailable.";
export const COVERAGE_MESSAGES: Record<CoverageProblem, string> = {
  missing_at_closing:
    `Opening and closing counts covered different bottles/lots: stock that should still be here was not in the closing count, ${UNAVAILABLE}`,
  missing_at_opening:
    `Opening and closing counts covered different bottles/lots: some stock was here that the opening count did not cover and that no delivery or move explains, ${UNAVAILABLE}`,
  empty_not_closed:
    `An open bottle of this wine is recorded as empty but was neither closed nor in the closing count, ${UNAVAILABLE}`,
  received_not_counted:
    `A delivery of this wine arrived between the two counts but was not fully counted at closing, ${UNAVAILABLE}`,
  receipt_unclear:
    `A delivery of this wine arrived or was taken back between the two counts, but its receiving record does not state one clear quantity, ${UNAVAILABLE}`,
  uncounted_stock:
    `The records show stock of this wine that a count left out, for example a delivery whose bottles are not set up for counting yet, ${UNAVAILABLE}`,
  stock_unclear:
    `Too much has changed since these counts to check that they covered all recorded stock of this wine, ${UNAVAILABLE}`,
};
export const SPLIT_COUNT_MESSAGE =
  `This wine was counted in more than one part, and its stock or sales changed between the parts, ${UNAVAILABLE}`;

const remaining = z.object({ remainingMl: z.number() });
const SERVICE_KINDS = new Set(["open", "pour", "waste", "undo", "close"]);
const lotOf = (key: string) => key.split(":")[0];
const place = z.object({ custodyLocationId: z.string().min(1) });

export type CoverageInput = {
  /** Null when the wine had no stock at opening, because all of it arrived inside the window. */
  opening: PackageCount | null;
  closing: PackageCount;
  lots: readonly LotReceipt[];
  /** This wine's stock events. Rows outside the window are ignored. */
  events: readonly PhysicalEventRow[];
  openingMicros: bigint;
  cutoffMicros: bigint;
};

/**
 * Checks that the two counts describe the same stock once deliveries, moves and opened
 * bottles between them are followed place by place. Returns null when they do. A move
 * changes only where stock must be found, never how much is expected.
 */
export function findCoverageProblem(input: CoverageInput): CoverageProblem | null {
  const { opening, closing, openingMicros, cutoffMicros } = input;
  const inWindow = (at: bigint) => at > openingMicros && at <= cutoffMicros;
  const openingKeys = opening?.sealedByKey ?? new Map<string, never>();

  // Counts recorded before places were tracked name only the lot.
  const lotOnly = new Set([...openingKeys.keys(), ...closing.sealedByKey.keys()].filter((key) => !key.includes(":")));
  const keyOf = (lotId: string, locationId: string | undefined) =>
    !locationId || lotOnly.has(lotId) ? lotId : `${lotId}:${locationId}`;

  const events = input.events
    .map((row) => ({ row, at: micros(parseInstant(row.occurred_at)) }))
    .filter(({ at }) => inWindow(at))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.row.id.localeCompare(b.row.id)))
    .map(({ row }) => row);
  const sourceOf = (row: PhysicalEventRow): string | null => {
    if (row.event_kind === "open") return keyOf(row.lot_id, row.custody_location_id);
    const before = place.safeParse(row.before_state);
    return before.success ? keyOf(row.lot_id, before.data.custodyLocationId) : null;
  };

  // What the records say is sealed at each place, starting from the opening count.
  const balance = new Map<string, number>();
  for (const [key, count] of openingKeys) balance.set(key, count.counted);
  const add = (key: string, delta: number) => balance.set(key, (balance.get(key) ?? 0) + delta);

  // A delivery taken back leaves whole, wherever its bottles stood. The calculation subtracts all
  // of it, which is right only when the opening count found all of it.
  const reversed = new Set<string>();
  for (const lot of input.lots) {
    if (lot.reversedMicros === null || !inWindow(lot.reversedMicros)) continue;
    reversed.add(lot.lotId);
    if (lot.receivedMicros > openingMicros) continue;
    if (!lot.recorded) return "receipt_unclear";
    let covered = 0;
    for (const [key, count] of openingKeys) if (lotOf(key) === lot.lotId) covered += count.counted;
    if (covered < lot.packages) return "missing_at_opening";
  }

  const received = new Set<string>();
  for (const lot of input.lots) {
    if (!inWindow(lot.receivedMicros)) continue;
    if (reversed.has(lot.lotId)) continue;
    if (!lot.recorded) return "receipt_unclear";
    received.add(lot.lotId);
    // A delivery lands in one place: the one its first bottle left, or the one it was counted in.
    const firstOut = events.find((row) => row.lot_id === lot.lotId && (row.event_kind === "open" || row.event_kind === "move"));
    const landed = firstOut
      ? sourceOf(firstOut)
      : [...closing.sealedByKey.keys()].find((key) => key === lot.lotId || key.startsWith(`${lot.lotId}:`));
    if (!landed) return "received_not_counted";
    add(landed, lot.packages);
  }

  // Service from a bottle the opening count missed would move sales and pours with no stock behind them.
  const opened = new Set(events.flatMap((row) => (row.event_kind === "open" && row.bottle_id ? [row.bottle_id] : [])));
  const closed = new Set<string>();
  const lastMl = new Map<string, number | null>();
  for (const row of events) {
    if ((row.event_kind === "open" || row.event_kind === "move") && !reversed.has(row.lot_id)) {
      const from = sourceOf(row);
      if (from === null) return "missing_at_opening";
      if (!openingKeys.has(from) && (balance.get(from) ?? 0) < 1) return "missing_at_opening";
      add(from, -1);
      if (row.event_kind === "move") add(keyOf(row.lot_id, row.custody_location_id), 1);
    }
    if (row.event_kind === "close" && row.bottle_id) closed.add(row.bottle_id);
    if (row.bottle_id && SERVICE_KINDS.has(row.event_kind)) {
      if (!opened.has(row.bottle_id) && !opening?.countedBottleIds.has(row.bottle_id)) return "missing_at_opening";
      const after = remaining.safeParse(row.after_state);
      lastMl.set(row.bottle_id, after.success ? after.data.remainingMl : null);
    }
  }

  for (const key of balance.keys()) if (reversed.has(lotOf(key))) balance.set(key, 0);

  for (const [key, packages] of balance) {
    if (packages > 0 && !closing.sealedByKey.has(key)) {
      return received.has(lotOf(key)) ? "received_not_counted" : "missing_at_closing";
    }
  }
  for (const [key, count] of closing.sealedByKey) {
    if (openingKeys.has(key) || received.has(lotOf(key))) continue;
    // Records just before the count must hold only what moved here, or the opening count missed stock.
    if (count.recordedBefore !== (balance.get(key) ?? 0)) return "missing_at_opening";
  }

  // Every open bottle is a line on the count sheet, so only a closed one may be left out. A bottle
  // recorded as empty is not proof: that record is what the count checks.
  for (const bottleId of new Set([...opening?.countedBottleIds ?? [], ...opened])) {
    if (closing.countedBottleIds.has(bottleId) || closed.has(bottleId)) continue;
    return lastMl.get(bottleId) === 0 ? "empty_not_closed" : "missing_at_closing";
  }
  for (const bottleId of closing.countedBottleIds) {
    if (!opening?.countedBottleIds.has(bottleId) && !opened.has(bottleId)) return "missing_at_opening";
  }
  return null;
}

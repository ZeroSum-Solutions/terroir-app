import { micros } from "@/domains/pilot/reconciliation/contract";
import { parseInstant, type buildLotMeta } from "./live-window-assemble";
import { bottleChange } from "./live-window-bottle-change";
import { isCorrectionCount } from "./live-window-corrected-count";
import type { LotReceipt } from "./live-window-receipts";
import type { PhysicalEventRow } from "./live-window-schemas";
import type { ExaminedSession, WineWindow } from "./live-window-select";
import { isHeld, type StockRecord } from "./live-window-stock";
import { packageLabel, type PackageLabelOverride, type ScopedPackageUnavailable } from "./scoped-reconciliation";

export const DELIVERY_NEVER_COUNTED =
  "A delivery of this wine arrived and no count has covered the wine since, so expected stock and variance are unavailable.";
export const DELIVERY_SINCE_COUNT =
  "A delivery of this wine arrived after this count and has not been counted yet. It is not part of this comparison.";
export const REPORT_DELIVERY_SINCE_COUNT =
  "At least one wine had a delivery after its last count. That delivery is not part of its comparison.";

export type UncountedInput = {
  /** Newest first, reaching back at least to `afterMicros`. */
  examined: readonly ExaminedSession[];
  lots: ReadonlyMap<string, LotReceipt[]>;
  eventsByPackage: ReadonlyMap<string, readonly PhysicalEventRow[]>;
  lotMeta: ReturnType<typeof buildLotMeta>;
  labels: Record<string, PackageLabelOverride>;
  /** Wines that already have a row of their own. */
  reported: ReadonlySet<string>;
  /** The period the report covers: after this instant, up to and including its cutoff. */
  afterMicros: bigint;
  cutoff: string;
  stock: StockRecord | null;
  /** The operations of every count, undone ones too. */
  countOperations: ReadonlySet<string>;
};

/** True while the records still place some of the lot here. A lot sold through has nothing left to count. */
function stillHeld(
  lot: LotReceipt, events: readonly PhysicalEventRow[], cutoffMicros: bigint, stock: StockRecord | null,
): boolean {
  const recorded = stock && isHeld(stock, lot, cutoffMicros);
  if (recorded !== null) return recorded;
  const own = events
    .map((row) => ({ row, at: micros(parseInstant(row.occurred_at)) }))
    .filter(({ row, at }) => row.lot_id === lot.lotId && at <= cutoffMicros)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const unsealed = new Set<string>();
  const open = new Set<string>();
  for (const { row } of own) {
    const change = bottleChange(row);
    if (change === "unclear") return true;
    if (!change || !row.bottle_id) continue;
    if (change.sealed < 0) unsealed.add(row.bottle_id);
    if (change.sealed > 0) unsealed.delete(row.bottle_id);
    if (change.isOpen) open.add(row.bottle_id);
    else open.delete(row.bottle_id);
  }
  return unsealed.size < lot.packages || open.size > 0;
}

/** True when the lot replaced a counted delivery and took over its count, so nobody still has to count it. */
const carriesCount = (lot: LotReceipt, events: readonly PhysicalEventRow[], countOperations: ReadonlySet<string>) =>
  events.some((row) => row.lot_id === lot.lotId && isCorrectionCount(row, countOperations));

const arrivedBetween = (lot: LotReceipt, afterMicros: bigint, cutoffMicros: bigint) =>
  lot.receivedMicros > afterMicros && lot.receivedMicros <= cutoffMicros
  && (lot.reversedMicros === null || lot.reversedMicros > cutoffMicros);

/** The compared wines that had a delivery after their own newest count, still here at the report's cutoff. */
export function deliveredSinceCount(
  input: Pick<UncountedInput, "lots" | "eventsByPackage" | "cutoff" | "stock" | "countOperations">, wines: readonly WineWindow[],
): Set<string> {
  const cutoffMicros = micros(input.cutoff);
  return new Set(wines.filter(({ packageId, closing }) => (input.lots.get(packageId) ?? []).some((lot) =>
    arrivedBetween(lot, closing.cutoff.cutoffMicros, cutoffMicros)
    && !carriesCount(lot, input.eventsByPackage.get(packageId) ?? [], input.countOperations)
    && stillHeld(lot, input.eventsByPackage.get(packageId) ?? [], cutoffMicros, input.stock)))
    .map((wine) => wine.packageId));
}

/**
 * One unavailable row for each wine that was delivered inside the report's period, is still
 * here, and has not been counted since. Without it the wine would simply be absent, and the
 * report would read as if every wine had been checked.
 */
export function uncountedDeliveries(input: UncountedInput): ScopedPackageUnavailable[] {
  const cutoffMicros = micros(input.cutoff);
  const rows: ScopedPackageUnavailable[] = [];
  for (const [packageId, lots] of input.lots) {
    if (input.reported.has(packageId)) continue;
    const events = input.eventsByPackage.get(packageId) ?? [];
    const uncounted = lots.find((lot) => arrivedBetween(lot, input.afterMicros, cutoffMicros)
      && !carriesCount(lot, events, input.countOperations)
      && !input.examined.some((session) => session.cutoffMicros >= lot.receivedMicros && session.counts.has(packageId))
      && stillHeld(lot, events, cutoffMicros, input.stock));
    const meta = uncounted && input.lotMeta.get(uncounted.lotId);
    if (!meta) continue;
    const { wineId, vintageYear, packageVolumeMl } = meta;
    rows.push({
      status: "unavailable", packageId, wineId, vintageYear, packageVolumeMl,
      label: packageLabel({ packageId, vintageYear, packageVolumeMl }, input.labels[packageId]),
      expected: null, counted: null, variance: null, attributed: null, unexplained: null,
      reason: "incomplete_history", message: DELIVERY_NEVER_COUNTED, evidenceIds: [], citations: [], count: null,
      window: { openingAt: null, cutoff: input.cutoff, openingBasis: "none", openingSessionIds: [], closingSessionIds: [] },
    });
  }
  return rows;
}

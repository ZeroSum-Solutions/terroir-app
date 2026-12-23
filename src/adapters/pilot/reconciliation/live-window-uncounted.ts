import { micros } from "@/domains/pilot/reconciliation/contract";
import { parseInstant, type buildLotMeta } from "./live-window-assemble";
import type { LotReceipt } from "./live-window-receipts";
import type { PhysicalEventRow } from "./live-window-schemas";
import type { ExaminedSession } from "./live-window-select";
import { packageLabel, type PackageLabelOverride, type ScopedPackageUnavailable } from "./scoped-reconciliation";

export const DELIVERY_NEVER_COUNTED =
  "A delivery of this wine arrived and no count has covered the wine since, so expected stock and variance are unavailable.";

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
};

/** True while the records still place some of the lot here. A lot sold through has nothing left to count. */
function stillHeld(lot: LotReceipt, events: readonly PhysicalEventRow[], cutoffMicros: bigint): boolean {
  const opened = new Set<string>();
  const closed = new Set<string>();
  for (const row of events) {
    if (row.lot_id !== lot.lotId || !row.bottle_id || micros(parseInstant(row.occurred_at)) > cutoffMicros) continue;
    if (row.event_kind === "open") opened.add(row.bottle_id);
    if (row.event_kind === "close") closed.add(row.bottle_id);
  }
  return opened.size < lot.packages || [...opened].some((bottleId) => !closed.has(bottleId));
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
    const uncounted = lots.find((lot) => lot.receivedMicros > input.afterMicros && lot.receivedMicros <= cutoffMicros
      && (lot.reversedMicros === null || lot.reversedMicros > cutoffMicros)
      && !input.examined.some((session) => session.cutoffMicros >= lot.receivedMicros && session.counts.has(packageId))
      && stillHeld(lot, events, cutoffMicros));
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

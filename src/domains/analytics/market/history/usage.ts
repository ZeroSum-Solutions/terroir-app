import { PurchasingHistoryError } from "./contract";
import type { BottleEvent, HistoryEvent } from "./facts";

export type PackageUsage = {
  usageMl: number;
  wasteMl: number;
  countAdjustmentMl: number;
  pours: number;
  wastes: number;
  undone: number;
  countAdjustments: number;
};
export type LotPackage = { packageId: string; packageVolumeMl: number };

export const emptyUsage = (): PackageUsage =>
  ({ usageMl: 0, wasteMl: 0, countAdjustmentMl: 0, pours: 0, wastes: 0, undone: 0, countAdjustments: 0 });

function volume(from: number, to: number): number {
  const ml = from - to;
  if (![from, to].every((value) => Number.isSafeInteger(value) && value >= 0) || ml < 1) {
    throw new PurchasingHistoryError("event_volume_invalid");
  }
  return ml;
}

/** Volume restored to each pour or waste entry, whenever the undo was recorded. */
function restoredByEvent(events: readonly HistoryEvent[]): Map<string, { ml: number; lotId: string }> {
  const restored = new Map<string, { ml: number; lotId: string }>();
  for (const event of events) {
    if (event.kind !== "undo") continue;
    if (event.reversesEventId === null) throw new PurchasingHistoryError("undo_invalid");
    const before = restored.get(event.reversesEventId);
    if (before && before.lotId !== event.lotId) throw new PurchasingHistoryError("undo_invalid");
    restored.set(event.reversesEventId, { ml: (before?.ml ?? 0) + volume(event.afterMl, event.beforeMl), lotId: event.lotId });
  }
  return restored;
}

/**
 * Net usage, waste and count changes per package for `[start, end]`.
 *
 * An undo belongs to the entry it takes back, not to the moment it was
 * recorded: a pour in the window undone later is taken off, and an undo in the
 * window of an older pour changes nothing here, because that pour was never in
 * this window's usage. Counts are kept apart: a correction is not consumption.
 */
export function summarizeUsage(
  events: readonly HistoryEvent[], lots: ReadonlyMap<string, LotPackage>, start: number, end: number,
): Map<string, PackageUsage> {
  const byPackage = new Map<string, PackageUsage>();
  const restored = restoredByEvent(events);
  for (const event of events) {
    const lot = lots.get(event.lotId);
    if (!lot) throw new PurchasingHistoryError("facts_inconsistent");
    const at = Date.parse(event.occurredAt);
    if (Number.isNaN(at)) throw new PurchasingHistoryError("event_volume_invalid");
    if (event.kind === "undo" || at < start || at > end) continue;
    const usage = byPackage.get(lot.packageId) ?? emptyUsage();
    byPackage.set(lot.packageId, usage);
    if (event.kind === "sealed_count" || event.kind === "count") {
      const change = event.kind === "sealed_count"
        ? (event.afterPackages - event.beforePackages) * lot.packageVolumeMl
        : event.afterMl - event.beforeMl;
      if (!Number.isSafeInteger(change)) throw new PurchasingHistoryError("event_volume_invalid");
      usage.countAdjustmentMl += change;
      if (change !== 0) usage.countAdjustments += 1;
      continue;
    }
    addConsumption(usage, event, restored.get(event.id));
  }
  return byPackage;
}

function addConsumption(usage: PackageUsage, event: BottleEvent, undo: { ml: number; lotId: string } | undefined): void {
  const taken = volume(event.beforeMl, event.afterMl);
  if (undo && (undo.lotId !== event.lotId || undo.ml > taken)) throw new PurchasingHistoryError("undo_invalid");
  const net = taken - (undo?.ml ?? 0);
  if (net === 0) {
    usage.undone += 1;
    return;
  }
  if (event.kind === "pour") {
    usage.usageMl += net;
    usage.pours += 1;
  } else {
    usage.wasteMl += net;
    usage.wastes += 1;
  }
}

import { DAY_MS, PurchasingHistoryError, type PurchasingRow, type WindowDays } from "./contract";
import { costMovement, type DatedCost } from "./cost";
import type { HistoryCost, HistoryFacts, HistoryLot } from "./facts";
import { averageDaily, averagingPeriodMs, daysOfSupply, hasEnoughHistory, onHandFor, stockByPackage } from "./supply";
import { compareInstants, isoInstant } from "./instant";
import { emptyUsage, summarizeUsage } from "./usage";

export type HistoryWindow = { days: WindowDays; start: string; end: string };
export type PurchasingHistory = { historyStart: string | null; rows: PurchasingRow[] };

/** The window of `days` times 24 hours that ends at `asOf`. */
export function historyWindow(days: WindowDays, asOf: Date): HistoryWindow {
  return { days, start: new Date(asOf.getTime() - days * DAY_MS).toISOString(), end: asOf.toISOString() };
}

/**
 * When each receipt's delivery arrived. A replacement is recorded at the moment
 * of the correction, so it takes the date of the delivery it corrects: an old
 * delivery corrected today is not the latest delivery. A correction and the
 * reversal of what it corrects are one write, so a parent that is missing or
 * still standing means the reads saw two moments.
 */
function deliveryDates(lots: readonly HistoryLot[], reversed: ReadonlySet<string>): Map<string, string> {
  const receipts = new Map(lots.map((lot) => [lot.receiptId, lot]));
  const dates = new Map<string, string>();
  for (const lot of receipts.values()) {
    let origin = lot;
    const visited = new Set([lot.receiptId]);
    while (origin.correctsReceiptId !== null && !visited.has(origin.correctsReceiptId)) {
      const parent = receipts.get(origin.correctsReceiptId);
      if (!parent || !reversed.has(parent.receiptId)) throw new PurchasingHistoryError("facts_inconsistent");
      visited.add(parent.receiptId);
      origin = parent;
    }
    dates.set(lot.receiptId, origin.receivedAt);
  }
  return dates;
}

const earliest = (dates: readonly string[]): string | null =>
  dates.reduce<string | null>((first, date) => (first === null || compareInstants(date, first) < 0 ? date : first), null);

/** Every reversal, balance and bottle must name a lot that was read. */
function assertLotsCover(facts: Pick<HistoryFacts, "lots" | "reversedReceiptIds" | "stock">): void {
  const lots = new Set(facts.lots.map((lot) => lot.lotId)), receipts = new Set(facts.lots.map((lot) => lot.receiptId));
  const stockLots = facts.stock
    ? [...facts.stock.sealed.map((lot) => lot.lotId), ...facts.stock.open.map((bottle) => bottle.lotId), ...facts.stock.unseenLotIds] : [];
  if (stockLots.some((lotId) => !lots.has(lotId)) || [...facts.reversedReceiptIds].some((receiptId) => !receipts.has(receiptId))) {
    throw new PurchasingHistoryError("facts_inconsistent");
  }
}

/** Refuses deliveries, reversals and stock that contradict each other: the reads saw two moments. */
export function assertFactsAgree(facts: Pick<HistoryFacts, "lots" | "reversedReceiptIds" | "stock">): void {
  assertLotsCover(facts);
  deliveryDates(facts.lots, facts.reversedReceiptIds);
}

function costsByPackage(costs: readonly HistoryCost[], facts: HistoryFacts, dates: ReadonlyMap<string, string>) {
  const lines = new Map(facts.lots.map((lot) => [lot.receiptLineId, lot]));
  const byPackage = new Map<string, DatedCost[]>();
  for (const cost of costs) {
    const lot = lines.get(cost.receiptLineId);
    if (!lot) throw new PurchasingHistoryError("facts_inconsistent");
    if (lot.receiptId !== cost.receiptId) throw new PurchasingHistoryError("cost_invalid");
    if (facts.reversedReceiptIds.has(lot.receiptId)) continue;
    const list = byPackage.get(lot.packageId) ?? [];
    list.push({ amountMinor: cost.amountMinor, currency: cost.currency, receiptId: cost.receiptId,
      receivedAt: dates.get(lot.receiptId)!, recordedAt: lot.receivedAt });
    byPackage.set(lot.packageId, list);
  }
  return byPackage;
}

function groupByPackage(lots: readonly HistoryLot[]): Map<string, HistoryLot[]> {
  const groups = new Map<string, HistoryLot[]>();
  for (const lot of lots) {
    const group = groups.get(lot.packageId);
    if (group) group.push(lot);
    else groups.set(lot.packageId, [lot]);
  }
  return groups;
}

const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byWine = (a: PurchasingRow, b: PurchasingRow) => text(a.producerName, b.producerName) || text(a.wineName, b.wineName)
  || (a.vintageYear ?? 0) - (b.vintageYear ?? 0) || a.volumeMl - b.volumeMl || text(a.packageId, b.packageId);

/**
 * One row per package the venue has a standing receipt for, or whose stock
 * changed in the window. Pure: the same facts always give the same rows.
 */
export function buildPurchasingHistory(facts: HistoryFacts, window: HistoryWindow): PurchasingHistory {
  assertLotsCover(facts);
  const start = Date.parse(window.start), end = Date.parse(window.end);
  const lotPackages = new Map(facts.lots.map((lot) => [lot.lotId, lot]));
  const dates = deliveryDates(facts.lots, facts.reversedReceiptIds);
  const standing = facts.lots.filter((lot) => !facts.reversedReceiptIds.has(lot.receiptId));
  const historyStart = earliest(standing.map((lot) => dates.get(lot.receiptId)!));
  const enoughHistory = hasEnoughHistory(historyStart === null ? null : Date.parse(historyStart), end);
  const usageByPackage = summarizeUsage(facts.events, lotPackages, start, end);
  const costs = facts.costs && costsByPackage(facts.costs, facts, dates);

  const stock = facts.stock && stockByPackage(facts.stock);
  const unseenPackages = new Set(facts.stock?.unseenLotIds.map((lotId) => lotPackages.get(lotId)?.packageId));

  const rows: PurchasingRow[] = [];
  for (const [packageId, lots] of groupByPackage(facts.lots)) {
    const kept = lots.filter((lot) => !facts.reversedReceiptIds.has(lot.receiptId));
    const usage = usageByPackage.get(packageId) ?? emptyUsage();
    const changed = usage.usageMl > 0 || usage.wasteMl > 0 || usage.countAdjustments > 0;
    if (kept.length === 0 && !changed) continue;
    // Names come from the newest receipt: an older snapshot may hold a name that was corrected since.
    const named = lots.reduce((newest, lot) => (compareInstants(lot.receivedAt, newest.receivedAt) > 0 ? lot : newest));
    const firstReceivedAt = earliest(kept.map((lot) => dates.get(lot.receiptId)!));
    const periodMs = averagingPeriodMs(start, end, firstReceivedAt === null ? null : Date.parse(firstReceivedAt));
    const onHand = onHandFor(kept.map((lot) => lot.lotId), stock?.get(packageId), unseenPackages.has(packageId));
    rows.push({
      packageId, ...named.identity, volumeMl: named.packageVolumeMl,
      windowStart: window.start, windowEnd: window.end, asOf: window.end,
      firstReceivedAt: firstReceivedAt && isoInstant(firstReceivedAt),
      usageMl: usage.usageMl, wasteMl: usage.wasteMl, countAdjustmentMl: usage.countAdjustmentMl,
      averageDaily: enoughHistory ? averageDaily(usage.usageMl, periodMs) : null,
      onHand,
      daysOfSupply: daysOfSupply({ enoughHistory, onHand, usageMl: usage.usageMl, periodMs }),
      evidence: { pours: usage.pours, wastes: usage.wastes, undone: usage.undone, countAdjustments: usage.countAdjustments,
        receipts: new Set(kept.map((lot) => lot.receiptId)).size },
      ...(costs ? { cost: costMovement(costs.get(packageId) ?? []) } : {}),
    });
  }
  return { historyStart: historyStart && isoInstant(historyStart), rows: rows.sort(byWine) };
}

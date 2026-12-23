import { DAY_MS, MIN_HISTORY_DAYS, type DaysOfSupply, type OnHand, type PurchasingRow } from "./contract";
import type { HistoryStock } from "./facts";

const big = (value: number) => BigInt(value);

type SealedRow = HistoryStock["sealed"][number];
export type PackageStock = { sealed: readonly SealedRow[]; openMl: number; openLotIds: readonly string[] };

export function stockByPackage(stock: HistoryStock): Map<string, PackageStock> {
  const byPackage = new Map<string, { sealed: SealedRow[]; openMl: number; openLotIds: string[] }>();
  const entry = (packageId: string) => {
    const found = byPackage.get(packageId) ?? { sealed: [], openMl: 0, openLotIds: [] };
    byPackage.set(packageId, found);
    return found;
  };
  for (const lot of stock.sealed) entry(lot.packageId).sealed.push(lot);
  for (const bottle of stock.open) {
    const held = entry(bottle.packageId);
    held.openMl += bottle.remainingMl;
    held.openLotIds.push(bottle.lotId);
  }
  return byPackage;
}

/**
 * Sealed packages plus what is left in open bottles. Stock is unknown when it
 * was not read, when a standing lot has no balance in the read (a finished lot
 * keeps a zero balance, so a missing one is not a zero), when some of its
 * bottles stand at a place the read does not cover, or when a delivery that was
 * taken back still shows stock: that contradicts itself and is never added up.
 */
export function onHandFor(standingLotIds: readonly string[], stock: PackageStock | undefined, hasUnseenBottles: boolean): OnHand {
  if (!stock || stock.sealed.length === 0 || hasUnseenBottles) return { state: "unknown" };
  const seen = new Set(stock.sealed.map((lot) => lot.lotId));
  if (standingLotIds.some((lotId) => !seen.has(lotId))) return { state: "unknown" };
  const standing = new Set(standingLotIds);
  if (stock.sealed.some((lot) => lot.packageCount > 0 && !standing.has(lot.lotId)) || stock.openLotIds.some((lotId) => !standing.has(lotId))) return { state: "unknown" };
  const sealedPackages = stock.sealed.reduce((sum, lot) => sum + lot.packageCount, 0);
  const sealedMl = stock.sealed.reduce((sum, lot) => sum + lot.packageCount * lot.packageVolumeMl, 0);
  return { state: "known", ml: sealedMl + stock.openMl, sealedPackages, openMl: stock.openMl };
}

/**
 * The part of the window the package was in the venue, at least one day. A wine
 * that arrived six days ago is averaged over six days: over all 28 its use would
 * look slower than it is, and its stock would seem to last longer.
 */
export function averagingPeriodMs(start: number, end: number, firstReceived: number | null): number {
  return Math.max(DAY_MS, end - Math.max(start, firstReceived ?? start));
}

export function hasEnoughHistory(historyStart: number | null, asOf: number): boolean {
  return historyStart !== null && asOf - historyStart >= MIN_HISTORY_DAYS * DAY_MS;
}

/** Millilitres per day, rounded to one decimal place, for display. Days of supply uses the exact ratio. */
export function averageDaily(usageMl: number, periodMs: number): NonNullable<PurchasingRow["averageDaily"]> {
  const overDays = Math.round((periodMs / DAY_MS) * 10) / 10;
  const scaled = big(usageMl) * big(DAY_MS) * big(10);
  if (usageMl > 0 && scaled < big(periodMs)) return { ml: 0.1, underOneTenth: true, overDays };
  return { ml: Number((scaled * big(2) + big(periodMs)) / (big(periodMs) * big(2))) / 10, overDays };
}

export function daysOfSupply(input: { enoughHistory: boolean; onHand: OnHand; usageMl: number; periodMs: number }): DaysOfSupply {
  if (!input.enoughHistory) return { state: "not_enough_history" };
  if (input.onHand.state === "unknown") return { state: "stock_unknown" };
  if (input.usageMl === 0) return { state: "no_usage" };
  const tenths = (big(input.onHand.ml) * big(input.periodMs) * big(10)) / (big(input.usageMl) * big(DAY_MS));
  if (input.onHand.ml > 0 && tenths === big(0)) return { state: "known", days: 0.1, underOneTenth: true };
  return { state: "known", days: Number(tenths) / 10 };
}

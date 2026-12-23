import { readCosts, readLots, readReversedReceipts } from "@/adapters/pilot/purchasing/ledger-rows";
import { PurchasingReadError } from "@/adapters/pilot/purchasing/pages";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import type { HistoryCost, HistoryLot } from "@/domains/analytics/market/history";
import type { CustodyScope } from "@/domains/custody/contract";
import type { MarginRow, WinePrices } from "@/domains/pilot/pricing/contract";
import { compareByLowestMargin, marginOf, roundedMargin } from "@/domains/pilot/pricing/margin";

export type LatestCost = { amountMinor: string; currency: string; packageMl: number; receivedAt: string };

/**
 * When each delivery really arrived. A correction is stored with the moment of the correction, so it takes the date of
 * the delivery it corrects, as in purchasing: correcting an old invoice must not make its cost the latest one.
 */
function deliveryDates(lots: readonly HistoryLot[], reversed: ReadonlySet<string>): Map<string, string> {
  const receipts = new Map(lots.map((lot) => [lot.receiptId, lot]));
  return new Map(lots.map((lot) => {
    let origin = lot;
    const visited = new Set<string>();
    while (origin.correctsReceiptId !== null && !visited.has(origin.correctsReceiptId)) {
      const parent = receipts.get(origin.correctsReceiptId);
      // A correction and the reversal of what it corrects are one write: without both, the rows are not one moment.
      if (!parent || !reversed.has(parent.receiptId)) throw new PurchasingReadError("read_unavailable");
      visited.add(parent.receiptId);
      origin = parent;
    }
    return [lot.receiptId, origin.receivedAt];
  }));
}

/**
 * The cost of one package on its newest delivery that has a recorded cost and was not taken back. A newer delivery
 * without a cost does not hide it, which is why the page shows the date. When the same delivery moment has two costs,
 * the higher one is used, so a margin is never flattered.
 */
export function latestCosts(lots: readonly HistoryLot[], costs: readonly HistoryCost[], reversedReceipts: readonly string[]): Map<string, LatestCost> {
  const reversed = new Set(reversedReceipts), dates = deliveryDates(lots, reversed);
  const byLine = new Map<string, HistoryCost[]>();
  for (const cost of costs) byLine.set(cost.receiptLineId, [...byLine.get(cost.receiptLineId) ?? [], cost]);
  const latest = new Map<string, LatestCost>();
  for (const lot of lots) {
    if (reversed.has(lot.receiptId)) continue;
    const receivedAt = dates.get(lot.receiptId)!;
    for (const cost of byLine.get(lot.receiptLineId) ?? []) {
      const known = latest.get(lot.packageId), newer = known ? Date.parse(receivedAt) - Date.parse(known.receivedAt) : 1;
      if (newer > 0 || (newer === 0 && known && BigInt(cost.amountMinor) > BigInt(known.amountMinor))) {
        latest.set(lot.packageId, { amountMinor: cost.amountMinor, currency: cost.currency, packageMl: lot.packageVolumeMl, receivedAt });
      }
    }
  }
  return latest;
}

/**
 * Call only for someone who may see cost, and check that again after it. Row security on the cost view decides as well.
 * The readers keep only normalized product costs per package and refuse, never cut short, a venue past their limit.
 */
export async function readLatestCosts(client: ReceivingDb, scope: CustodyScope): Promise<Map<string, LatestCost>> {
  const before = await readReversedReceipts(client, scope);
  const [lots, costs] = await Promise.all([readLots(client, scope), readCosts(client, scope)]);
  const after = await readReversedReceipts(client, scope);
  // Reversals are only ever added. One saved in between could pair an old cost with new deliveries: ask again instead.
  if (before.length !== after.length) throw new PurchasingReadError("read_unavailable");
  return latestCosts(lots, costs, after);
}

/** One row per price in effect, lowest margin first, compared before rounding; prices without a margin come last. */
export function marginRows(prices: WinePrices, costs: ReadonlyMap<string, LatestCost>): MarginRow[] {
  return prices.prices.flatMap((series) => {
    const price = series.current;
    if (!price || price.amountMinor === null || price.currency === null || price.taxBasis === null) return [];
    const cost = costs.get(series.packageId) ?? null;
    const margin = marginOf({ amountMinor: price.amountMinor, currency: price.currency, taxBasis: price.taxBasis }, series.pourMl, cost);
    return [{ margin, row: {
      packageId: series.packageId, serving: series.serving, pourMl: series.pourMl, priceMinor: price.amountMinor, currency: price.currency, priceFrom: price.from,
      cost: cost && { amountMinor: cost.amountMinor, currency: cost.currency, receivedAt: cost.receivedAt },
      margin: margin.state === "known" ? { state: "known" as const, ...roundedMargin(margin) } : margin,
    } }];
  }).sort((left, right) => compareByLowestMargin(left.margin, right.margin)).map((item) => item.row);
}

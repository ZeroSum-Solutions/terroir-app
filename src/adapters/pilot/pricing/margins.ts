import { readCosts, readLots, readReversedReceipts } from "@/adapters/pilot/purchasing/ledger-rows";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import type { HistoryCost, HistoryLot } from "@/domains/analytics/market/history";
import type { CustodyScope } from "@/domains/custody/contract";
import type { MarginRow, WinePrices } from "@/domains/pilot/pricing/contract";
import { marginOf, roundedMargin } from "@/domains/pilot/pricing/margin";

export type LatestCost = { amountMinor: string; currency: string; packageMl: number; receivedAt: string };

/**
 * The cost of one package on its newest delivery that has a recorded cost and was not taken back. A newer delivery
 * without a cost does not hide it, which is why the page shows the date. When the same delivery moment has two costs,
 * the higher one is used, so a margin is never flattered.
 */
export function latestCosts(lots: readonly HistoryLot[], costs: readonly HistoryCost[], reversedReceipts: readonly string[]): Map<string, LatestCost> {
  const reversed = new Set(reversedReceipts);
  const byLine = new Map<string, HistoryCost[]>();
  for (const cost of costs) byLine.set(cost.receiptLineId, [...byLine.get(cost.receiptLineId) ?? [], cost]);
  const latest = new Map<string, LatestCost>();
  for (const lot of lots) {
    if (reversed.has(lot.receiptId)) continue;
    for (const cost of byLine.get(lot.receiptLineId) ?? []) {
      const known = latest.get(lot.packageId), newer = known ? Date.parse(lot.receivedAt) - Date.parse(known.receivedAt) : 1;
      if (newer > 0 || (newer === 0 && known && BigInt(cost.amountMinor) > BigInt(known.amountMinor))) {
        latest.set(lot.packageId, { amountMinor: cost.amountMinor, currency: cost.currency, packageMl: lot.packageVolumeMl, receivedAt: lot.receivedAt });
      }
    }
  }
  return latest;
}

/** Call only for someone who may see cost, and check that again after it. Row security on the cost view decides as well. */
export async function readLatestCosts(client: ReceivingDb, scope: CustodyScope): Promise<Map<string, LatestCost>> {
  const [lots, costs] = await Promise.all([readLots(client, scope), readCosts(client, scope)]);
  // Last, so a delivery taken back while the others were read is left out.
  return latestCosts(lots, costs, await readReversedReceipts(client, scope));
}

/** One row per price in effect. */
export function marginRows(prices: WinePrices, costs: ReadonlyMap<string, LatestCost>): MarginRow[] {
  return prices.prices.flatMap((series) => {
    const price = series.current;
    if (!price || price.amountMinor === null || price.currency === null || price.taxBasis === null) return [];
    const cost = costs.get(series.packageId) ?? null;
    const margin = marginOf({ amountMinor: price.amountMinor, currency: price.currency, taxBasis: price.taxBasis }, series.pourMl, cost);
    return [{
      packageId: series.packageId, serving: series.serving, pourMl: series.pourMl, priceMinor: price.amountMinor, currency: price.currency, priceFrom: price.from,
      cost: cost && { amountMinor: cost.amountMinor, currency: cost.currency, receivedAt: cost.receivedAt },
      margin: margin.state === "known" ? { state: "known" as const, ...roundedMargin(margin) } : margin,
    }];
  });
}

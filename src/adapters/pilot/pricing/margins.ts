import { readCostAccess } from "@/adapters/pilot/purchasing/cost-access";
import { costRows, lotRows, readCosts, readLots, readReversedReceipts, reversalRows } from "@/adapters/pilot/purchasing/ledger-rows";
import { assertUnchanged, PurchasingReadError } from "@/adapters/pilot/purchasing/pages";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import type { HistoryCost, HistoryLot } from "@/domains/analytics/market/history";
import { compareInstants } from "@/domains/analytics/market/history/instant";
import type { CustodyScope } from "@/domains/custody/contract";
import type { MarginRow, WinePrices } from "@/domains/pilot/pricing/contract";
import { compareByLowestMargin, marginOf, roundedMargin } from "@/domains/pilot/pricing/margin";

/** "differs": the latest delivery moment has costs in more than one currency, so no one of them can be chosen. */
export type LatestCost = { receivedAt: string; cost: { amountMinor: string; currency: string; packageMl: number } | "differs" };

/** One record names another that was not read: a write came between two reads, so the reads are worth repeating. */
const twoMoments = () => new PurchasingReadError("records_changed");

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
      if (!parent || !reversed.has(parent.receiptId)) throw twoMoments();
      visited.add(parent.receiptId);
      origin = parent;
    }
    return [lot.receiptId, origin.receivedAt];
  }));
}

/**
 * The cost of one package on its newest delivery that has a recorded cost and was not taken back. A newer delivery
 * without a cost does not hide it, which is why the page shows the date. When the same delivery moment has two costs
 * in one currency, the higher one is used, so a margin is never flattered; in two currencies there is no cost to use.
 */
export function latestCosts(lots: readonly HistoryLot[], costs: readonly HistoryCost[], reversedReceipts: readonly string[]): Map<string, LatestCost> {
  const reversed = new Set(reversedReceipts), receipts = new Set(lots.map((lot) => lot.receiptId)), lines = new Map(lots.map((lot) => [lot.receiptLineId, lot]));
  if (reversedReceipts.some((receiptId) => !receipts.has(receiptId))) throw twoMoments();
  const dates = deliveryDates(lots, reversed), latest = new Map<string, LatestCost>();
  for (const cost of costs) {
    const lot = lines.get(cost.receiptLineId);
    if (!lot || lot.receiptId !== cost.receiptId) throw twoMoments();
    if (reversed.has(lot.receiptId)) continue;
    const receivedAt = dates.get(lot.receiptId)!, known = latest.get(lot.packageId);
    const found = { amountMinor: cost.amountMinor, currency: cost.currency, packageMl: lot.packageVolumeMl };
    const order = known ? compareInstants(receivedAt, known.receivedAt) : 1;
    if (order > 0) latest.set(lot.packageId, { receivedAt, cost: found });
    else if (order === 0 && known && known.cost !== "differs") {
      if (known.cost.currency !== found.currency) latest.set(lot.packageId, { receivedAt, cost: "differs" });
      else if (BigInt(found.amountMinor) > BigInt(known.cost.amountMinor)) latest.set(lot.packageId, { receivedAt, cost: found });
    }
  }
  return latest;
}

/**
 * Call only for someone who may see cost, and check that again after it. Row security on the cost view decides as well.
 * The readers keep only normalized product costs per package and refuse, never cut short, a venue past their limit.
 * These records are only ever added to, so equal counts mean that all of them describe one moment: `recheck` counts
 * them, and is called after everything else that has to belong to that moment was read.
 */
async function readLatestCosts(client: ReceivingDb, scope: CustodyScope): Promise<{ costs: Map<string, LatestCost>; recheck: () => Promise<void> }> {
  const [lots, reversed] = await Promise.all([readLots(client, scope), readReversedReceipts(client, scope)]);
  const costs = await readCosts(client, scope);
  return {
    costs: latestCosts(lots, costs, reversed),
    recheck: async () => {
      await Promise.all([assertUnchanged(client, lotRows(scope), lots.length), assertUnchanged(client, reversalRows(scope), reversed.length),
        assertUnchanged(client, costRows(scope), costs.length)]);
    },
  };
}

const inEffect = (prices: WinePrices) => prices.prices.map((series) => `${series.packageId}|${series.pourMl ?? ""}|${series.current?.priceId ?? ""}`).sort().join();
const ATTEMPTS = 2;

/**
 * Prices and costs of one moment: the prices are read before and after the costs and must be the same ones, and then no
 * delivery, reversal or cost may have been added. A change in between is read once more, after asking again whether the caller may see cost, and then refused as records_changed.
 * Null when that access is gone.
 */
export async function readMarginRows(client: ReceivingDb, scope: CustodyScope, readPrices: () => Promise<WinePrices>): Promise<{ readAt: string; rows: MarginRow[] } | null> {
  for (let attempt = 1; ; attempt += 1) {
    if (!await readCostAccess(client, scope)) return null;
    try {
      const before = await readPrices(), { costs, recheck } = await readLatestCosts(client, scope), after = await readPrices();
      if (inEffect(before) !== inEffect(after)) throw twoMoments();
      await recheck();
      return { readAt: after.readAt, rows: marginRows(after, costs) };
    } catch (error) {
      if (attempt >= ATTEMPTS || !(error instanceof PurchasingReadError) || error.code !== "records_changed") throw error;
    }
  }
}

/** One row per price in effect, lowest margin first, compared before rounding; prices without a margin come last. */
export function marginRows(prices: WinePrices, costs: ReadonlyMap<string, LatestCost>): MarginRow[] {
  return prices.prices.flatMap((series) => {
    const price = series.current;
    if (!price || price.amountMinor === null || price.currency === null || price.taxBasis === null) return [];
    const latest = costs.get(series.packageId) ?? null, cost = latest?.cost ?? null;
    const margin = marginOf({ amountMinor: price.amountMinor, currency: price.currency, taxBasis: price.taxBasis }, series.pourMl, cost);
    return [{ margin, row: {
      packageId: series.packageId, serving: series.serving, pourMl: series.pourMl, priceId: price.priceId, priceMinor: price.amountMinor, currency: price.currency, priceFrom: price.from,
      cost: latest && cost && cost !== "differs" ? { amountMinor: cost.amountMinor, currency: cost.currency, receivedAt: latest.receivedAt } : null,
      margin: margin.state === "known" ? { state: "known" as const, ...roundedMargin(margin) } : margin,
    } }];
  }).sort((left, right) => compareByLowestMargin(left.margin, right.margin)).map((item) => item.row);
}

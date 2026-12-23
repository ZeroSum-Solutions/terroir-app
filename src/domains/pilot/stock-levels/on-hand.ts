import type { HistoryLot, HistoryStock } from "@/domains/analytics/market/history";
import { assertFactsAgree } from "@/domains/analytics/market/history/history";
import { onHandFor, stockByPackage } from "@/domains/analytics/market/history/supply";

export type OnHandFacts = { lots: readonly HistoryLot[]; reversedReceiptIds: ReadonlySet<string>; stock: HistoryStock };

/**
 * Sealed packages on hand for each wine asked about, by the rule purchasing uses, so the two never state different
 * stock. Null is unknown, and stays unknown: it is not a zero. A wine with no standing delivery and no trace of stock
 * anywhere has none. Tracked sealed bottles are already inside the balance and are never added to it. Facts that
 * contradict each other, such as a reversal or a balance of a delivery nobody read, are refused as purchasing refuses them.
 */
export function sealedOnHand(packageIds: readonly string[], facts: OnHandFacts): Map<string, number | null> {
  assertFactsAgree(facts);
  const packageOf = new Map(facts.lots.map((lot) => [lot.lotId, lot.packageId]));
  const stock = stockByPackage(facts.stock);
  const unseen = new Set(facts.stock.unseenLotIds.map((lotId) => packageOf.get(lotId)));
  const standing = new Map<string, string[]>();
  for (const lot of facts.lots) {
    if (facts.reversedReceiptIds.has(lot.receiptId)) continue;
    standing.set(lot.packageId, [...(standing.get(lot.packageId) ?? []), lot.lotId]);
  }
  return new Map(packageIds.map((packageId) => {
    const lotIds = standing.get(packageId) ?? [], held = stock.get(packageId);
    if (lotIds.length === 0 && !held && !unseen.has(packageId)) return [packageId, 0];
    const onHand = onHandFor(lotIds, held, unseen.has(packageId));
    return [packageId, onHand.state === "known" ? onHand.sealedPackages : null];
  }));
}

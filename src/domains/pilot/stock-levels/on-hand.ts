import type { HistoryLot, HistoryStock } from "@/domains/analytics/market/history";
import { onHandFor, stockByPackage } from "@/domains/analytics/market/history/supply";

export type OnHandFacts = { lots: readonly HistoryLot[]; reversedReceiptIds: ReadonlySet<string>; stock: HistoryStock };

/**
 * Sealed packages on hand for each wine asked about, by the rule purchasing uses, so the two never state different
 * stock. Null is unknown, and stays unknown: it is not a zero. A wine with no standing delivery, no balance and no
 * bottle anywhere has none. Tracked sealed bottles are already inside the balance and are never added to it.
 */
export function sealedOnHand(packageIds: readonly string[], facts: OnHandFacts): Map<string, number | null> {
  const packageOf = new Map(facts.lots.map((lot) => [lot.lotId, lot.packageId]));
  const inStock = [...facts.stock.sealed.map((lot) => lot.lotId), ...facts.stock.open.map((bottle) => bottle.lotId), ...facts.stock.unseenLotIds];
  // Stock of a delivery these reads do not know means they saw two moments.
  if (inStock.some((lotId) => !packageOf.has(lotId))) throw new Error("stock_levels_records_changed");
  const stock = stockByPackage(facts.stock);
  const unseen = new Set(facts.stock.unseenLotIds.map((lotId) => packageOf.get(lotId)));
  const standing = new Map<string, string[]>();
  for (const lot of facts.lots) {
    if (facts.reversedReceiptIds.has(lot.receiptId)) continue;
    standing.set(lot.packageId, [...(standing.get(lot.packageId) ?? []), lot.lotId]);
  }
  return new Map(packageIds.map((packageId) => {
    const lotIds = standing.get(packageId) ?? [], held = stock.get(packageId);
    if (lotIds.length === 0 && !unseen.has(packageId) && (held?.sealed.length ?? 0) === 0) return [packageId, 0];
    const onHand = onHandFor(lotIds, held, unseen.has(packageId));
    return [packageId, onHand.state === "known" ? onHand.sealedPackages : null];
  }));
}

import type { ReconciliationInput } from "@/domains/pilot/reconciliation/contract";
import type { buildLotMeta } from "./live-window-assemble";
import type { LotReceipt } from "./live-window-receipts";
import { isHeld, type StockRecord } from "./live-window-stock";

export type VenueWines = {
  lotMeta: ReturnType<typeof buildLotMeta>;
  lots: ReadonlyMap<string, LotReceipt[]>;
  stock: StockRecord | null;
  /** When each package with a row of its own was counted for it: compared, refused, or compared between other dates. */
  countedAt: ReadonlyMap<string, readonly bigint[]>;
};

/** False only when the records show that none of the package was here at either count or came between them. */
function mayHaveBeenHere(lots: readonly LotReceipt[], stock: StockRecord | null, opening: bigint, closing: bigint): boolean {
  return lots.some((lot) => {
    if (lot.receivedMicros > closing || (lot.reversedMicros !== null && lot.reversedMicros <= opening)) return false;
    return lot.receivedMicros > opening || stock === null
      || [opening, closing].some((at) => isHeld(stock, lot, at) !== false);
  });
}

/**
 * The wines of one calculation that have another vintage or size it does not see. Two bottles
 * look like a swap only when no third could be the real counterpart, so each of these is named.
 */
export function winesWithUnseenPackages(
  ready: ReconciliationInput["packages"], { lotMeta, lots, stock, countedAt }: VenueWines, opening: bigint, closing: bigint,
): NonNullable<ReconciliationInput["unavailableCounts"]> {
  const readyIds = new Set(ready.map((row) => row.packageId));
  const unseen = new Set<string>();
  // A count of it in this window can carry the other half of a swap. One before or after cannot.
  const countedHere = (packageId: string) => (countedAt.get(packageId) ?? []).some((at) => at >= opening && at <= closing);
  const packageWine = new Map([...lotMeta.values()].map((meta) => [meta.packageId, meta.wineId]));
  const wines = new Set(ready.map((row) => row.wineId));
  for (const [packageId, wineId] of packageWine) {
    if (readyIds.has(packageId) || !wines.has(wineId) || unseen.has(wineId)) continue;
    if (countedHere(packageId) || mayHaveBeenHere(lots.get(packageId) ?? [], stock, opening, closing)) unseen.add(wineId);
  }
  const groups = new Map(ready.filter((row) => unseen.has(row.wineId))
    .map(({ wineId, count: { sessionId } }) => [`${wineId} ${sessionId}`, { wineId, sessionId }]));
  return [...groups.values()];
}

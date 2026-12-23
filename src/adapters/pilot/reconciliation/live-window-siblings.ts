import type { ReconciliationInput } from "@/domains/pilot/reconciliation/contract";
import type { buildLotMeta } from "./live-window-assemble";
import type { LotReceipt } from "./live-window-receipts";
import type { WineWindow } from "./live-window-select";
import { isHeld, type StockRecord } from "./live-window-stock";

export type VenueWines = {
  lotMeta: ReturnType<typeof buildLotMeta>;
  lots: ReadonlyMap<string, LotReceipt[]>;
  stock: StockRecord | null;
  /** When each package with a row of its own was counted for it: compared, refused, or compared between other dates. */
  countedAt: ReadonlyMap<string, readonly CountedTime[]>;
};
/** `foundNone`: the count found none, the records agreed, and the package could be compared. */
type CountedTime = { at: bigint; foundNone: boolean };

/** When each package was counted, for `countedAt`. A refused package keeps every count in doubt. */
export function countedTimes(wines: readonly WineWindow[], refused: ReadonlySet<string>): Map<string, CountedTime[]> {
  return new Map(wines.map(({ packageId, closing, opening }) => [packageId, [closing, ...opening ? [opening] : []].flatMap(({ count, sessions }) => {
    const foundNone = !refused.has(packageId) && count.sealedPackageCount === 0 && count.countedBottleIds.size === 0
      && [...count.sealedByKey.values()].every(({ counted, recordedBefore }) => counted === 0 && recordedBefore === 0);
    return sessions.map((session) => ({ at: session.cutoffMicros, foundNone }));
  })]));
}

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
  // A count of it in this window can carry the other half of a swap. One before or after cannot, nor
  // can an opening count that found none: what came later is seen by the check of the records.
  const countedHere = (packageId: string) => (countedAt.get(packageId) ?? [])
    .some(({ at, foundNone }) => at >= opening && at <= closing && !(foundNone && at === opening));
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

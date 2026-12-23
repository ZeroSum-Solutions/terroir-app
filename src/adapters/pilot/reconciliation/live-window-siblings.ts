import { micros, type ReconciliationInput } from "@/domains/pilot/reconciliation/contract";
import { parseInstant, type buildLotMeta } from "./live-window-assemble";
import type { LotReceipt } from "./live-window-receipts";
import type { RawLiveWindowData } from "./live-window-schemas";
import type { ExaminedSession } from "./live-window-select";
import { isHeld, type StockRecord } from "./live-window-stock";

export type VenueWines = {
  lotMeta: ReturnType<typeof buildLotMeta>;
  lots: ReadonlyMap<string, LotReceipt[]>;
  stock: StockRecord | null;
  /** When each package was counted, in every count that still stands, also those no wine is compared by. */
  countedAt: ReadonlyMap<string, readonly CountedTime[]>;
  /** The first count after those read. What it covered is not known. */
  firstUnread: bigint | null;
};
/** `foundNone`: the count found none and the records agreed. */
type CountedTime = { at: bigint; foundNone: boolean };

/** When each package was counted, for `countedAt`. A wine's own two newest counts are not enough: an older one can lie in this window. */
export function countedTimes(examined: readonly ExaminedSession[]): Map<string, CountedTime[]> {
  const times = new Map<string, CountedTime[]>();
  for (const { cutoffMicros: at, counts } of examined) {
    for (const [packageId, count] of counts) {
      const foundNone = count.sealedPackageCount === 0 && count.countedBottleIds.size === 0
        && [...count.sealedByKey.values()].every(({ counted, recordedBefore }) => counted === 0 && recordedBefore === 0);
      times.set(packageId, [...times.get(packageId) ?? [], { at, foundNone }]);
    }
  }
  return times;
}

/** Packages with a stock event or a till record between the two counts. A bottle can come and go there, and neither count shows it. */
function seenBetween(raw: Pick<RawLiveWindowData, "events" | "observations">, lotMeta: VenueWines["lotMeta"], opening: bigint, closing: bigint) {
  const between = ({ occurred_at }: { occurred_at: string }) => {
    const at = micros(parseInstant(occurred_at));
    return at > opening && at <= closing;
  };
  return new Set([
    ...raw.events.filter(between).map((row) => lotMeta.get(row.lot_id)?.packageId),
    ...raw.observations.filter(between).map((row) => row.package_id),
  ]);
}

/** False only when the records show that none of the package was here at either count or was delivered between them. */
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
  ready: ReconciliationInput["packages"], raw: Pick<RawLiveWindowData, "events" | "observations">,
  { lotMeta, lots, stock, countedAt }: VenueWines, opening: bigint, closing: bigint,
): NonNullable<ReconciliationInput["unavailableCounts"]> {
  const readyIds = new Set(ready.map((row) => row.packageId));
  const unseen = new Set<string>();
  // A count of it in this window can carry the other half of a swap. One before or after cannot, nor
  // can an opening count that found none: what came later is seen by the check of the records.
  const countedHere = (packageId: string) => (countedAt.get(packageId) ?? [])
    .some(({ at, foundNone }) => at >= opening && at <= closing && !(foundNone && at === opening));
  const seen = seenBetween(raw, lotMeta, opening, closing);
  const packageWine = new Map([...lotMeta.values()].map((meta) => [meta.packageId, meta.wineId]));
  const wines = new Set(ready.map((row) => row.wineId));
  for (const [packageId, wineId] of packageWine) {
    if (readyIds.has(packageId) || !wines.has(wineId) || unseen.has(wineId)) continue;
    if (countedHere(packageId) || seen.has(packageId) || mayHaveBeenHere(lots.get(packageId) ?? [], stock, opening, closing)) unseen.add(wineId);
  }
  const groups = new Map(ready.filter((row) => unseen.has(row.wineId))
    .map(({ wineId, count: { sessionId } }) => [`${wineId} ${sessionId}`, { wineId, sessionId }]));
  return [...groups.values()];
}

/**
 * Deliveries of one package at one place look the same on the shelf, so a person counts them as one number.
 * The count command still takes one target per delivery (lot). These pure helpers form the group and turn the
 * typed number into per-lot targets; the targets always add up to the number typed.
 */

/** The most sealed packages one lot can be recorded with at one place. */
export const LOT_COUNT_LIMIT = 1000;

type LotAtPlace = { lotId: string; custodyLocationId: string };
export type LotFacts = { packageId: string; receivedAt?: string };
export type SealedLotGroup<T extends LotAtPlace> = {
  custodyLocationId: string;
  /** Null when current stock has no such lot, so nothing says which package it holds. */
  packageId: string | null;
  /** Oldest delivery first when `deliveryOrderKnown`; otherwise by lot id, which is stable but says nothing about age. */
  lots: T[];
  deliveryOrderKnown: boolean;
};

const byId = (a: LotAtPlace, b: LotAtPlace) => (a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0);

/**
 * Groups by package and place, in the order each group first appears. A lot that stock no longer has stands alone:
 * its captured name alone can't tell two vintages apart. Delivery order is used only when every lot has a date.
 */
export function groupSealedLots<T extends LotAtPlace>(lots: readonly T[], facts: ReadonlyMap<string, LotFacts>): SealedLotGroup<T>[] {
  const groups = new Map<string, { custodyLocationId: string; packageId: string | null; lots: T[] }>();
  for (const lot of lots) {
    const packageId = facts.get(lot.lotId)?.packageId ?? null;
    const key = `${lot.custodyLocationId}:${packageId ?? `lot:${lot.lotId}`}`;
    const group = groups.get(key);
    if (group) group.lots.push(lot);
    else groups.set(key, { custodyLocationId: lot.custodyLocationId, packageId, lots: [lot] });
  }
  return [...groups.values()].map(group => {
    const received = new Map(group.lots.map(lot => [lot, Date.parse(facts.get(lot.lotId)?.receivedAt ?? "")]));
    const deliveryOrderKnown = [...received.values()].every(Number.isFinite);
    return { ...group, deliveryOrderKnown,
      lots: [...group.lots].sort((a, b) => (deliveryOrderKnown ? received.get(a)! - received.get(b)! : 0) || byId(a, b)) };
  });
}

/**
 * Per-lot targets for one counted total. `expected` is ordered oldest first. A shortage comes off the oldest lot
 * first; an overage goes on the newest, and on to the next newest once a lot holds the limit. It depends only on
 * the expected counts and the total, never on an earlier target, so the same number always gives the same split.
 */
export function allocateSealedCount(expected: readonly number[], counted: number): number[] {
  if (!expected.length || expected.some(count => !Number.isInteger(count) || count < 0 || count > LOT_COUNT_LIMIT)) throw new RangeError("invalid_expected_count");
  if (!Number.isInteger(counted) || counted < 0 || counted > expected.length * LOT_COUNT_LIMIT) throw new RangeError("invalid_counted_total");
  const targets = [...expected];
  let change = counted - expected.reduce((sum, count) => sum + count, 0);
  for (let i = 0; change < 0; i++) {
    const taken = Math.min(targets[i], -change);
    targets[i] -= taken; change += taken;
  }
  for (let i = targets.length - 1; change > 0; i--) {
    const added = Math.min(LOT_COUNT_LIMIT - targets[i], change);
    targets[i] += added; change -= added;
  }
  return targets;
}

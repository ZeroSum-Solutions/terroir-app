/**
 * Deliveries of one package at one place look the same on the shelf, so a person counts them as one number.
 * The count command still takes one target per delivery (lot). These pure helpers form the group and turn the
 * typed number into per-lot targets; the targets always add up to the number typed.
 */

/** The most sealed packages one lot can be recorded with at one place. */
export const LOT_COUNT_LIMIT = 1000;

type LotAtPlace = { lotId: string; custodyLocationId: string };
export type LotFacts = { packageId: string; receivedAt?: string; /** Taken back or replaced: nothing more can be counted on it. */ reversed?: boolean };
export type SealedLotGroup<T extends LotAtPlace> = {
  custodyLocationId: string;
  /** Null when current stock has no such lot, so nothing says which package it holds. */
  packageId: string | null;
  /** Oldest delivery first when `deliveryOrderKnown`; otherwise by lot id, which is stable but says nothing about age. */
  lots: T[];
  deliveryOrderKnown: boolean;
};

/** Digits after the second, so two deliveries in the same millisecond still go in order: the database keeps microseconds. */
const fraction = (at: string) => (/\.(\d+)/.exec(at)?.[1] ?? "").padEnd(9, "0");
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
    const received = new Map(group.lots.map(lot => { const at = facts.get(lot.lotId)?.receivedAt ?? ""; return [lot, { ms: Date.parse(at), fraction: fraction(at) }]; }));
    const deliveryOrderKnown = [...received.values()].every(at => Number.isFinite(at.ms));
    const byArrival = (a: T, b: T) => { const x = received.get(a)!, y = received.get(b)!; return x.ms - y.ms || (x.fraction < y.fraction ? -1 : x.fraction > y.fraction ? 1 : 0); };
    return { ...group, deliveryOrderKnown,
      lots: [...group.lots].sort((a, b) => (deliveryOrderKnown ? byArrival(a, b) : 0) || byId(a, b)) };
  });
}

/** The most that can be counted on these lots together. */
export const sealedCapacity = (expected: readonly number[], reversed: readonly boolean[]) =>
  expected.reduce((sum, count, i) => sum + (reversed[i] ? count : LOT_COUNT_LIMIT), 0);

/**
 * Per-lot targets for one counted total. `expected` is ordered oldest first. A shortage comes off the oldest lot
 * first; an overage goes on the newest that isn't reversed, and on to the next once a lot holds the limit. It depends only on
 * the expected counts, which lots are reversed and the total, never on an earlier target, so the same number always gives the same split.
 */
export function allocateSealedCount(expected: readonly number[], counted: number, reversed: readonly boolean[] = []): number[] {
  if (!expected.length || expected.some(count => !Number.isInteger(count) || count < 0 || count > LOT_COUNT_LIMIT)) throw new RangeError("invalid_expected_count");
  if (!Number.isInteger(counted) || counted < 0 || counted > sealedCapacity(expected, reversed)) throw new RangeError("invalid_counted_total");
  const targets = [...expected];
  let change = counted - expected.reduce((sum, count) => sum + count, 0);
  for (let i = 0; change < 0; i++) {
    const taken = Math.min(targets[i], -change);
    targets[i] -= taken; change += taken;
  }
  for (let i = targets.length - 1; change > 0; i--) {
    const added = reversed[i] ? 0 : Math.min(LOT_COUNT_LIMIT - targets[i], change);
    targets[i] += added; change -= added;
  }
  return targets;
}

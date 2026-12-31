/** The sums of the Reviews port as plain functions. The database works them out in the same way. */

/** How many reviews, by as many people, an average needs. */
export const AVERAGE_FROM = 5;
/** A range covers the prices that were seen in this many years. */
export const PRICE_YEARS = 2;

export type CountFacts = {
  audience: "everyone" | "members" | "followers" | "only_me";
  /** Not one that a merge set aside. */
  current: boolean;
  hidden: boolean;
  /** The writer has an open profile and an account that is turned on, and didn't withdraw consent. */
  writerStands: boolean;
  byProducer: boolean;
};
export function countsInRating({ audience, current, hidden, writerStands, byProducer }: CountFacts): boolean {
  return current && !hidden && writerStands && !byProducer && (audience === "everyone" || audience === "members");
}

/** In stars to one decimal, a half rounded up. `reviews` are only those that count. */
export function averageOf(reviews: readonly { memberId: string; halfStars: number }[]): { count: number; average: number | null } {
  const people = new Set(reviews.map(({ memberId }) => memberId)).size, sum = reviews.reduce((all, { halfStars }) => all + halfStars, 0);
  return { count: reviews.length, average: people < AVERAGE_FROM ? null : Math.round((sum * 5) / reviews.length) / 10 };
}

/** The lowest and the highest for each group, in the order in which the groups first come. Amounts are digits, never floats. */
export function rangesOf<T extends { price: { amountMinor: string; currency: string } }>(prices: readonly T[], group: (one: T) => string) {
  const found = new Map<string, { first: T; low: string; high: string; count: number }>();
  for (const one of prices) {
    const key = `${group(one)} ${one.price.currency}`, held = found.get(key), { amountMinor } = one.price;
    if (!held) found.set(key, { first: one, low: amountMinor, high: amountMinor, count: 1 });
    else found.set(key, {
      ...held, count: held.count + 1,
      low: BigInt(amountMinor) < BigInt(held.low) ? amountMinor : held.low, high: BigInt(amountMinor) > BigInt(held.high) ? amountMinor : held.high,
    });
  }
  return [...found.values()];
}

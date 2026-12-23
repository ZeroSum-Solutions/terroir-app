/**
 * Ledger times carry microseconds, which `Date` drops. Two deliveries recorded
 * in one millisecond still have an order, so they are compared in full.
 */
function microseconds(instant: string): bigint {
  const fraction = /\.([0-9]+)/.exec(instant)?.[1] ?? "";
  const wholeSeconds = Date.parse(fraction ? instant.replace(`.${fraction}`, "") : instant) / 1000;
  return BigInt(wholeSeconds) * BigInt(1_000_000) + BigInt(fraction.padEnd(6, "0").slice(0, 6));
}

/** Negative when `a` is earlier, positive when it is later, 0 at the same microsecond. */
export function compareInstants(a: string, b: string): number {
  const first = microseconds(a), second = microseconds(b);
  return first < second ? -1 : first > second ? 1 : 0;
}

/** The one form dates leave in: UTC, to the millisecond. */
export const isoInstant = (instant: string) => new Date(instant).toISOString();

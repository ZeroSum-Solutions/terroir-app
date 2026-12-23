import { micros, type ReconciliationInput } from "./contract";

type Movement = ReconciliationInput["movements"][number];

/**
 * Leaves out each delivery recorded after the next count of its package, with its reversal. A
 * delivery booked late can explain one surplus: that of the last count before it. A count in
 * between is the later one, so the bottle must not be offered here as well.
 * `nextCount` is the first count after this comparison that covered the package or may have.
 */
export function beforeNextCount(
  movements: readonly Movement[], nextCount: (packageId: string) => bigint | null,
): Movement[] {
  const later = new Set(movements.flatMap((row) => {
    const next = row.kind === "receive" ? nextCount(row.packageId) : null;
    return next !== null && micros(row.occurredAt) > next ? [row.id] : [];
  }));
  return movements.filter((row) => !later.has(row.id) && !(row.kind === "reverse" && later.has(row.reversesMovementId)));
}

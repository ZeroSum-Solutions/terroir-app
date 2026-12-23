/**
 * Which count sessions of one wine belong together.
 *
 * A venue with more than 100 count lines is counted in parts, and each part is its own
 * session with its own cutoff. One wine can therefore have an open bottle in part 1 and
 * its sealed lots in part 2. The rule, walking back from the newest session that counted
 * the wine, joins an earlier session to the newer ones only when all of these hold:
 *
 * 1. It counted none of the same items. Counting an item twice means a new count.
 * 2. Its cutoff is at most COUNT_PARTS_MAX_SPAN_MICROS before the newest part (inclusive).
 * 3. The wine had no stock movement and no sale after its cutoff, up to and including the
 *    next part's cutoff. With no change in between, both parts describe the same moment,
 *    so adding them is exact and a moved bottle cannot be counted in two places.
 *
 * The first session that fails ends the group and starts the previous count.
 */
export const COUNT_PARTS_MAX_SPAN_MICROS = BigInt(6 * 60 * 60) * BigInt(1_000_000);

export type CountPart = { cutoffMicros: bigint; items: ReadonlySet<string> };
export type CountGroup<T extends CountPart> = {
  /** Newest first. The group's cutoff is its newest part's cutoff. */
  parts: T[];
  /** Why the next older session was not joined. Null when there is none. */
  endedBy: "recount" | "span" | "activity" | null;
};

/** `parts` in any order; `hasActivity(after, through)` covers (after, through]. Groups come newest first. */
export function groupCountParts<T extends CountPart>(
  parts: readonly T[],
  hasActivity: (after: bigint, through: bigint) => boolean,
): CountGroup<T>[] {
  const ordered = [...parts].sort((a, b) => (a.cutoffMicros > b.cutoffMicros ? -1 : a.cutoffMicros < b.cutoffMicros ? 1 : 0));
  const groups: CountGroup<T>[] = [];
  for (const part of ordered) {
    const group = groups.at(-1);
    if (!group) {
      groups.push({ parts: [part], endedBy: null });
      continue;
    }
    const seen = group.parts.some((other) => [...part.items].some((item) => other.items.has(item)));
    const span = group.parts[0].cutoffMicros - part.cutoffMicros;
    if (seen) group.endedBy = "recount";
    else if (span > COUNT_PARTS_MAX_SPAN_MICROS) group.endedBy = "span";
    else if (hasActivity(part.cutoffMicros, group.parts.at(-1)!.cutoffMicros)) group.endedBy = "activity";
    else {
      group.parts.push(part);
      continue;
    }
    groups.push({ parts: [part], endedBy: null });
  }
  return groups;
}

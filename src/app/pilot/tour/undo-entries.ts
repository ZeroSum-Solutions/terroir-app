import type { Change } from "./stock";
import type { CountEntries, CountEntry } from "./types";

/** What a confirmed change did to the count entry of its wine, kept so Undo can reverse exactly that. */
export type EntryTrail = { prior?: CountEntry; after?: CountEntry };

/**
 * The count entry a confirmed change leaves behind. A confirmed count marks
 * its entry submitted; any other change that moves sealed stock drops the
 * entry, since its expected figure no longer holds.
 */
export function entryAfterSave(change: Change, prior: CountEntry | undefined): CountEntry | undefined {
  if (!prior) return undefined;
  if (change.action === "count") return { ...prior, submitted: true };
  return change.next.bottles !== change.wine.bottles ? undefined : prior;
}

/** Puts `entry` under `id`, or removes the key when there is no entry. */
export function withEntry(entries: CountEntries, id: string, entry: CountEntry | undefined): CountEntries {
  if (entry) return { ...entries, [id]: entry };
  if (!(id in entries)) return entries;
  const rest = { ...entries };
  delete rest[id];
  return rest;
}

/**
 * Count entries once a change is undone. If the entry is still the one the
 * change left behind, the entry from before the change comes back. If the
 * user has typed a new count since, that draft is kept and re-based on the
 * restored stock, so Undo never throws away work typed after the confirm.
 */
export function entriesAfterUndo(entries: CountEntries, change: Change, trail: EntryTrail): CountEntries {
  const id = change.wine.id;
  const now = entries[id];
  if (now === trail.after) return withEntry(entries, id, trail.prior);
  if (now && !now.submitted && now.expected === change.next.bottles) {
    // A reason explains a shortfall or a surplus. If re-basing flips the draft
    // from one side to the other, or onto the restored figure, the reason no
    // longer applies, the same as when the count is typed across sides.
    const expected = change.wine.bottles;
    const sameSide = Math.sign(now.value - expected) === Math.sign(now.value - now.expected);
    return withEntry(entries, id, { ...now, expected, reason: sameSide ? now.reason : "" });
  }
  return entries;
}

/** Plain words for the live region after an undo: what was undone and where the stock stands now. */
export function undoneNotice(change: Change): string {
  const { wine } = change;
  const stock = change.action === "pour"
    ? `${wine.remaining} ml left in the open bottle`
    : `${wine.bottles} sealed ${wine.bottles === 1 ? "bottle" : "bottles"}`;
  return `Undone. Bin ${wine.bin} is back to ${stock}.`;
}

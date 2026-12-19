import type { Change } from "./stock";
import type { CountEntries, CountEntry, TourWine } from "./types";

/**
 * True when every bin has a saved count. A finished count is a snapshot: it
 * stays finished, whatever the stock does afterwards, until a new count starts
 * or the demo resets.
 */
export function isFinished(wines: TourWine[], entries: CountEntries): boolean {
  return wines.length > 0 && wines.every((wine) => entries[wine.id]?.submitted);
}

/**
 * The count entry a confirmed change leaves behind. A confirmed count marks its
 * entry submitted, against the stock it replaced. Another change that moves
 * sealed stock keeps a typed draft and its reason, so the panel can ask the
 * reader to check it. While a count is still open it drops a saved count, which
 * no longer holds. Once the count is finished (`finished`) every saved count
 * stays: the snapshot is not reopened, and the panel notes the stock change.
 */
export function entryAfterSave(change: Change, prior: CountEntry | undefined, finished = false): CountEntry | undefined {
  if (!prior) return undefined;
  if (change.action === "count") return { ...prior, expected: change.wine.bottles, submitted: true };
  if (change.next.bottles === change.wine.bottles) return prior;
  return prior.submitted && !finished ? undefined : prior;
}

/** Puts `entry` under `id`, or removes the key when there is no entry. */
export function withEntry(entries: CountEntries, id: string, entry: CountEntry | undefined): CountEntries {
  if (entry) return { ...entries, [id]: entry };
  if (!(id in entries)) return entries;
  const rest = { ...entries };
  delete rest[id];
  return rest;
}

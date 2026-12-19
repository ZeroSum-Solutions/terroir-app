import type { Change } from "./stock";
import type { CountEntries, CountEntry } from "./types";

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

import { useSyncExternalStore } from "react";

/**
 * The places, each a row or a search, whose add has no answer yet. Kept outside the form, because the form can go and come back
 * before the answer, and a second add sent by then could list the same wine twice.
 */
const unanswered = new Set<string>(), watchers = new Set<() => void>();
function watch(changed: () => void) { watchers.add(changed); return () => { watchers.delete(changed); }; }

export const isAdding = (place: string) => unanswered.has(place);
export function setAdding(place: string, on: boolean): void {
  if (on) unanswered.add(place); else unanswered.delete(place);
  for (const changed of watchers) changed();
}
export function useAdding(place: string): boolean { return useSyncExternalStore(watch, () => isAdding(place), () => false); }

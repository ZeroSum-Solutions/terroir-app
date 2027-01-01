"use client";

import { useSyncExternalStore } from "react";

let changes = 0;
const told = new Set<() => void>();

/**
 * Tells every part of the page that the reader asked to link a wine of theirs or to take a link back, whatever came of it: after no
 * answer nobody knows. A session check would do it too, but it hides what is the reader's own and has Ask Terroir drop what was typed there.
 */
export function announceLinkChange(): void {
  changes += 1;
  for (const tell of told) tell();
}

/** Grows with each of those. A panel that shows what is linked to a wine's page reads it again then. */
export const useLinkChanges = (): number => useSyncExternalStore(subscribe, () => changes, () => 0);

function subscribe(tell: () => void) {
  told.add(tell);
  return () => { told.delete(tell); };
}

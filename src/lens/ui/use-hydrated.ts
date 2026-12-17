"use client";

import { useSyncExternalStore } from "react";

const noop = () => () => {};
/** False on the server and during hydration, true after. Clock and locale text waits for it. */
export function useHydrated() {
  return useSyncExternalStore(noop, () => true, () => false);
}

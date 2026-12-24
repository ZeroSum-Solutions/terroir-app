"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { availabilityFreshness, type AvailabilityReadState } from "@/domains/custody/availability";
import type { StockWorkspace } from "@/domains/custody/stock-read";

function observationClock() {
  let current = 0;
  let observationKey = "";
  return {
    snapshot: () => current,
    serverSnapshot: () => 0,
    subscribe: (key: string, notify: () => void) => {
      observationKey = key;
      const sample = () => { if (observationKey === key) { current = Date.now(); notify(); } };
      sample();
      const timer = setInterval(sample, 15_000);
      return () => clearInterval(timer);
    },
  };
}

/** How fresh the stock on a screen is, looked at again while the screen stays open. `now` is 0 before the first look. */
export function useStockFreshness(observation: StockWorkspace["observation"], readState: AvailabilityReadState) {
  const [clock] = useState(observationClock);
  const observationKey = `${observation?.startedAt ?? ""}:${observation?.completedAt ?? ""}`;
  const subscribe = useCallback((notify: () => void) => clock.subscribe(observationKey, notify), [clock, observationKey]);
  const now = useSyncExternalStore(subscribe, clock.snapshot, clock.serverSnapshot);
  return { now, freshness: availabilityFreshness(observation, now, readState) };
}

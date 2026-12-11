"use client";

import { useState, useSyncExternalStore } from "react";

function importClock() {
  let current = 0;
  return {
    snapshot: () => current,
    serverSnapshot: () => 0,
    subscribe: (notify: () => void) => {
      const sample = () => { current = Date.now(); notify(); };
      sample();
      const timer = setInterval(sample, 1_000);
      return () => clearInterval(timer);
    },
  };
}

export function useImportClock(): number {
  const [clock] = useState(importClock);
  return useSyncExternalStore(clock.subscribe, clock.snapshot, clock.serverSnapshot);
}

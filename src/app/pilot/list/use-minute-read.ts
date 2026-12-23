"use client";

import { useEffect, useRef } from "react";

const EVERY_MS = 60_000;

/**
 * Reads again about once a minute while the tab can be seen and `on` is true. A planned price can start at any time
 * and only an owner may be told when, so every other screen finds out this way. The next minute starts after the read
 * has finished. Coming back to the tab is a check of its own, with its own read.
 */
export function useMinuteRead(on: boolean, read: () => Promise<void>): void {
  const latest = useRef(read);
  useEffect(() => { latest.current = read; }, [read]);
  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout> | undefined, left = false;
    const plan = () => {
      clearTimeout(timer);
      if (!left && document.visibilityState === "visible") timer = setTimeout(() => void latest.current().finally(plan), EVERY_MS);
    };
    plan();
    document.addEventListener("visibilitychange", plan);
    return () => { left = true; clearTimeout(timer); document.removeEventListener("visibilitychange", plan); };
  }, [on]);
}

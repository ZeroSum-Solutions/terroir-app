"use client";

import { useEffect, useRef } from "react";

/** How long to wait between two reads: while somebody is busy on the page, and once nobody has touched it for a while. */
export type Pace = { busyMs: number; idleMs: number };
export const LIST_PACE: Pace = { busyMs: 10_000, idleMs: 60_000 };
const IDLE_AFTER_MS = 2 * 60_000;

/**
 * Asks again and again while the page is on screen, and never twice at once: the wait starts when the answer is in. A hidden
 * tab asks nothing. Touching the page after a rest asks at once. Coming back to the tab only starts the wait: the page reads
 * everything again by itself then, because the server is asked who is signed in.
 */
export function usePoll(ask: () => Promise<unknown>, { busyMs, idleMs }: Pace): void {
  const latest = useRef(ask);
  useEffect(() => { latest.current = ask; });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let [touchedAt, asking, over] = [Date.now(), false, false];
    const isIdle = () => Date.now() - touchedAt > IDLE_AFTER_MS;
    const wait = () => {
      clearTimeout(timer);
      if (!over && !document.hidden) timer = setTimeout(run, isIdle() ? idleMs : busyMs);
    };
    const run = async () => {
      if (asking) return;
      asking = true;
      await latest.current().catch(() => undefined);
      asking = false;
      wait();
    };
    const touched = () => {
      const rested = isIdle();
      touchedAt = Date.now();
      if (rested && !document.hidden) void run();
    };
    const shown = () => {
      touchedAt = Date.now();
      wait();
    };
    wait();
    window.addEventListener("pointerdown", touched);
    window.addEventListener("keydown", touched);
    document.addEventListener("visibilitychange", shown);
    return () => {
      over = true;
      clearTimeout(timer);
      window.removeEventListener("pointerdown", touched);
      window.removeEventListener("keydown", touched);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [busyMs, idleMs]);
}

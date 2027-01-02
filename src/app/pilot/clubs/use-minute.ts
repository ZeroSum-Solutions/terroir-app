"use client";

import { useSyncExternalStore } from "react";

export const MINUTE = 60_000;
const hears = (draw: () => void) => {
  const timer = setInterval(draw, MINUTE / 4);
  return () => clearInterval(timer);
};
/** The time of day, which moves on by itself once a minute. */
export const useMinute = () => useSyncExternalStore(hears, () => Math.floor(Date.now() / MINUTE), () => 0) * MINUTE;

"use client";

import { useEffect, useRef, useState } from "react";
import { clearWaitLeft } from "@/domains/custody/service-attempts";

/** What is left of the wait before an entry may be cleared, kept up to date while it is shown. Null until its start is known. */
export function useClearWait(sentAt: number | undefined, start: () => void): number | null {
  const [now, setNow] = useState(() => Date.now());
  const left = clearWaitLeft(sentAt, now), running = left !== 0;
  useEffect(() => {
    if (!running) return;
    const look = () => setNow(Date.now()), timer = setInterval(look, 1000);
    // A page in the background gets no regular timers.
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [running]);
  // Tried again with every look at the clock, for as long as another tab or a full device prevents it.
  const latest = useRef(start);
  useEffect(() => { latest.current = start; });
  useEffect(() => { if (clearWaitLeft(sentAt, now) === null) latest.current(); }, [sentAt, now]);
  return left;
}
export function waitWords(ms: number): string {
  const seconds = Math.ceil(ms / 1000), minutes = Math.floor(seconds / 60), rest = seconds % 60;
  return [minutes ? `${minutes} min` : "", rest || !minutes ? `${rest} s` : ""].filter(Boolean).join(" ");
}

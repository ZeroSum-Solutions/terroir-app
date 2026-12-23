"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { sendsEnded, subscribePending } from "./pending";

export const EVERY_MS = 60_000;
/**
 * Reads everything one screen shows. `newest` turns false as soon as anything newer is asked: nothing may be kept after
 * that. `unsure` is true when access is being checked. Gives in how many milliseconds a figure is known to change,
 * "failed" when nothing could be read, or "stop" when there is nothing left on screen to check.
 */
export type Read = (newest: () => boolean, unsure: boolean) => Promise<number | "failed" | "stop">;

/**
 * When a screen reads its figures, and which answer counts. It reads when it opens, when `again` is called, on every
 * return to the tab or change of session, and whenever a change that was sent has ended, wherever it was sent from.
 * Each of those outdates every read before it. After that it reads once a minute, or sooner when a price is known to
 * start, while the tab can be seen. `confirmed` is false from a check of access until a reading succeeds.
 * `given` means the first reading came with the screen itself; `on` is false when there is nothing to check.
 */
export function useReading(read: Read, { on = true, given = false } = {}) {
  const sends = useSyncExternalStore(subscribePending, sendsEnded, () => 0);
  const [asked, setAsked] = useState({ turn: 0, check: 0, on: true });
  const [ended, setEnded] = useState({ asked: given ? asked : null, sends, check: 0, failed: false });
  const latest = useRef({ read, ended });
  useEffect(() => { latest.current = { read, ended }; });
  useEffect(() => {
    const check = () => setAsked((now) => ({ turn: now.turn + 1, check: now.check + 1, on: true }));
    window.addEventListener("terroir:session-changed", check);
    return () => window.removeEventListener("terroir:session-changed", check);
  }, []);
  useEffect(() => {
    if (!on || !asked.on) return;
    let over = false, timer: ReturnType<typeof setTimeout> | undefined, due: number | null = Date.now() + EVERY_MS;
    const plan = () => {
      clearTimeout(timer);
      if (!over && due !== null && document.visibilityState === "visible") timer = setTimeout(() => void run(), Math.max(due - Date.now(), 0));
    };
    const run = async () => {
      due = null;
      const next = await latest.current.read(() => !over, latest.current.ended.check !== asked.check);
      if (over) return;
      due = next === "stop" ? null : Date.now() + (next === "failed" ? EVERY_MS : Math.min(next, EVERY_MS));
      setEnded((was) => ({ asked, sends, check: next === "failed" ? was.check : asked.check, failed: next === "failed" }));
      plan();
    };
    const known = latest.current.ended;
    if (known.asked === asked && known.sends === sends) plan(); else void run();
    document.addEventListener("visibilitychange", plan);
    return () => { over = true; clearTimeout(timer); document.removeEventListener("visibilitychange", plan); };
  }, [on, asked, sends]);
  return {
    loading: on && asked.on && (ended.asked !== asked || ended.sends !== sends),
    confirmed: ended.check === asked.check, failed: ended.failed,
    again: useCallback(() => setAsked((now) => ({ ...now, turn: now.turn + 1, on: true })), []),
    /** Nothing is read any more until `again` or the next check of access. */
    stop: useCallback(() => setAsked((now) => ({ ...now, turn: now.turn + 1, on: false })), []),
  };
}

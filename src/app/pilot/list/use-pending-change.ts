"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAnswerGuard } from "../setup/setup-api";
import type { Asked } from "./list-api";
import { pendingRequest, pendingVersion, sendKept, subscribePending, takeEnd, type Ended, type Kept, type Pending } from "./pending";

/**
 * The change without a clear answer, held by the page and not by the notice about it: it stays while it is sent
 * again, whatever else on the page changes. `onEnded` runs once when it is settled, also when the form or the page
 * that sent it was left before the answer came.
 */
export function usePendingChange(asked: Asked | null, onEnded: (kept: Kept, outcome: Ended) => void): { pending: Pending | null; tried: boolean; again: () => void } {
  useSyncExternalStore(subscribePending, pendingVersion, () => 0);
  const pending = asked && pendingRequest(asked), key = pending?.kept.request.requestKey ?? null;
  const [tried, setTried] = useState<string | null>(null);
  const answerGuard = useAnswerGuard();
  const latest = useRef({ onEnded, kept: pending?.kept ?? null });
  const before = useRef<Kept | null>(null);
  useEffect(() => { latest.current = { onEnded, kept: pending?.kept ?? null }; });
  useEffect(() => {
    const was = before.current, current = answerGuard();
    before.current = latest.current.kept;
    if (!was || was.request.requestKey === key) return;
    // Whoever sent it takes the end first; only what nobody took is told from here.
    setTimeout(() => {
      if (!current()) return;
      const outcome = takeEnd(was.request.requestKey);
      if (outcome) latest.current.onEnded(was, outcome);
    }, 0);
  }, [key, answerGuard]);

  async function again() {
    // Asked now, not when the button was drawn: a second press in the same moment sends nothing.
    const now = asked && pendingRequest(asked);
    if (!now || now.sending) return;
    const { kept } = now, current = answerGuard();
    const outcome = await sendKept(kept, { again: true });
    if (!current()) return;
    setTried(outcome.state === "unclear" ? kept.request.requestKey : null);
    if (outcome.state === "unclear") return;
    takeEnd(kept.request.requestKey);
    latest.current.onEnded(kept, outcome);
  }
  return { pending, tried: tried !== null && tried === key, again: () => void again() };
}

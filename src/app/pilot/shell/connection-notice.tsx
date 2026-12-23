"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";

export const OFFLINE_WORDS = "You’re offline. What you’ve typed stays on this screen. Nothing can be sent until you reconnect.";

function watchConnection(changed: () => void) {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => { window.removeEventListener("online", changed); window.removeEventListener("offline", changed); };
}

/**
 * Says when the device reports no connection. That report is only a hint, so nothing is disabled or
 * held back because of it. The status region is always there, so screen readers hear the words arrive.
 * It takes its own space and stays in view while scrolling; lit-rack.css keeps focused fields clear of it.
 * On a short window, or on a screen with its own sticky header (the tour), it scrolls away instead.
 */
export function ConnectionNotice() {
  const offline = useSyncExternalStore(watchConnection, () => navigator.onLine === false, () => false);
  return (
    <div role="status" data-offline={offline ? "true" : undefined}
      className="sticky top-0 z-[var(--z-sticky)] [@media(max-height:480px)]:static [&:has(~*_header.sticky)]:static">
      {offline ? <p className="border-b border-rule-strong bg-surface px-md pb-sm pt-[max(var(--spacing-sm),var(--safe-top))] text-body-sm font-medium text-ink shadow-card">{OFFLINE_WORDS}</p> : null}
    </div>
  );
}

/**
 * Loads a screen again when the connection returns. Pass true only while the screen shows its
 * "couldn't load" state and nothing else: a screen that still holds an entry keeps its own button.
 */
export function useRetryOnReconnect(unavailable: boolean, retry: () => void) {
  const latest = useRef(retry);
  useEffect(() => { latest.current = retry; });
  useEffect(() => {
    if (!unavailable) return;
    const again = () => latest.current();
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [unavailable]);
}

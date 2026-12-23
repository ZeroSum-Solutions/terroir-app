"use client";

import { useEffect, useEffectEvent, useRef } from "react";

import { moment } from "./decision-order";

export type RunningRequest = Readonly<{ epoch: number; signal: AbortSignal; at: number; asOf: number }>;

/**
 * The one request that may change the open chat. A venue change, a session
 * change and leaving the page each start a new epoch: what was running is
 * aborted, and whatever it still brings is out of date.
 */
export function useOneRequest(scopeKey: string, handlers: { onStart: () => void; onEpoch: () => void; onSessionChange: () => void }) {
  const epochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const endEpoch = useEffectEvent(() => {
    epochRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    handlers.onEpoch();
  });
  useEffect(() => {
    endEpoch();
    return () => endEpoch();
  }, [scopeKey]);

  // Same-venue account switch or sign-out: abort in-flight requests and purge prior actor transcript.
  const sessionChanged = useEffectEvent(() => {
    endEpoch();
    handlers.onSessionChange();
  });
  useEffect(() => {
    const onSessionChanged = () => sessionChanged();
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

  return {
    /** Set before React can redraw, so a second Enter in the same moment finds the first request and stops. */
    running: () => abortRef.current !== null,
    start(): RunningRequest {
      handlers.onStart();
      const controller = new AbortController();
      abortRef.current = controller;
      return { epoch: epochRef.current, signal: controller.signal, at: Date.now(), asOf: moment() };
    },
    outOfDate: ({ epoch }: RunningRequest) => epochRef.current !== epoch,
    settle({ signal }: RunningRequest) {
      if (abortRef.current?.signal === signal) abortRef.current = null;
    },
    abort: () => abortRef.current?.abort(),
  };
}

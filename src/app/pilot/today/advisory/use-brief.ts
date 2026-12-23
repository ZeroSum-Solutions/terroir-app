"use client";
import { useCallback, useEffect, useState } from "react";

import type { VenueSelection } from "../today-api";
import { loadBrief, type BriefLoad } from "./advisory-api";

/** A stalled read is reported as unavailable after this, so the empty Today screen never waits for it. */
export const BRIEF_READ_MS = 15_000;

export type BriefState = { kind: "checking" } | BriefLoad;

/**
 * The advice for one venue. A new venue or a new session starts from nothing, so one venue's cards
 * are never shown for another. A refresh keeps the cards on screen until the next answer arrives.
 */
export function useBrief(scope: VenueSelection | null, epoch: number, attempt: number): { brief: BriefState; retry: () => void } {
  const businessId = scope?.businessId;
  const venueId = scope?.venueId;
  const key = businessId && venueId ? `${businessId}:${venueId}:${epoch}` : "";
  const [retries, setRetries] = useState(0);
  const [state, setState] = useState<{ key: string; load: BriefLoad } | null>(null);
  useEffect(() => {
    if (!businessId || !venueId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); setState({ key, load: { kind: "unavailable" } }); }, BRIEF_READ_MS);
    void loadBrief({ businessId, venueId }, controller.signal).then((load) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      setState({ key, load });
    });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [businessId, venueId, key, attempt, retries]);
  const retry = useCallback(() => setRetries((n) => n + 1), []);
  return { brief: state && state.key === key ? state.load : { kind: "checking" }, retry };
}

"use client";
import { useEffect, useState } from "react";

import { loadVenueCapabilities, type VenueCapabilities } from "./today-access-api";
import type { VenueSelection } from "./today-api";

/** A stalled read never holds the screen: after this the server alone decides. */
export const ACCESS_READ_MS = 6_000;

/** "checking" until the read settles; "known" with null value when it could not be read. */
export type VenueAccess = { kind: "checking" } | { kind: "known"; value: VenueCapabilities | null };

/**
 * Capabilities for one venue. Only used to hide actions the server would refuse (confirming or
 * rejecting a receipt needs the receive grant) and to choose first-day links; the server still decides.
 */
export function useVenueCapabilities(scope: VenueSelection | null, epoch: number): VenueAccess {
  const businessId = scope?.businessId;
  const venueId = scope?.venueId;
  const key = businessId && venueId ? `${businessId}:${venueId}:${epoch}` : "";
  const [state, setState] = useState<{ key: string; value: VenueCapabilities | null } | null>(null);
  useEffect(() => {
    if (!businessId || !venueId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); setState({ key, value: null }); }, ACCESS_READ_MS);
    void loadVenueCapabilities({ businessId, venueId }, controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      setState({ key, value });
    });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [businessId, venueId, key]);
  return state && state.key === key ? { kind: "known", value: state.value } : { kind: "checking" };
}

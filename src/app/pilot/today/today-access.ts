"use client";
import { useEffect, useState } from "react";

import { loadVenueCapabilities, type VenueCapabilities } from "./today-access-api";
import type { VenueSelection } from "./today-api";

/**
 * Capabilities for the loaded venue, or null while unknown. Only used to hide actions the server
 * would refuse (confirming or rejecting a receipt needs the receive grant); the server still decides.
 */
export function useVenueCapabilities(scope: VenueSelection | null, epoch: number): VenueCapabilities | null {
  const key = scope ? `${scope.businessId}:${scope.venueId}:${epoch}` : "";
  const [state, setState] = useState<{ key: string; value: VenueCapabilities | null } | null>(null);
  const businessId = scope?.businessId;
  const venueId = scope?.venueId;
  useEffect(() => {
    if (!businessId || !venueId) return;
    const controller = new AbortController();
    void loadVenueCapabilities({ businessId, venueId }, controller.signal).then((value) => {
      if (!controller.signal.aborted) setState({ key, value });
    });
    return () => controller.abort();
  }, [businessId, venueId, key]);
  return state && state.key === key ? state.value : null;
}

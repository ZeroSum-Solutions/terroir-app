import { useSearchParams } from "next/navigation";
import { useState } from "react";
import type { SetupStatus } from "@/domains/setup/onboarding-contract";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { venueScopeFromParams } from "@/lib/pilot/venue-params";

type Business = SetupStatus["owned"][number];
type Venue = Business["venues"][number];

/** Whether two ids are the same one. Addresses may carry them in either case. */
export const sameId = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The restaurant an address names among those owned, or none: never another one. With no address the first is opened. */
export function ownedBusiness(owned: readonly Business[], businessId: string | null): Business | undefined {
  return businessId === null ? owned[0] : owned.find((item) => sameId(item.businessId, businessId));
}

/** The same for a venue of that restaurant. */
export function ownedVenue(business: Business | undefined, venueId: string | null): Venue | undefined {
  return venueId === null ? business?.venues[0] : business?.venues.find((item) => sameId(item.venueId, venueId));
}

/**
 * The restaurant whose team an address may open: the venue has to be one of its own too, or the header would name
 * nothing. One with no open venue can only be named without one.
 */
export function ownedTeam(owned: readonly Business[], link: { businessId: string | null; venueId: string | null }): Business | undefined {
  const business = ownedBusiness(owned, link.businessId);
  return ownedVenue(business, link.venueId) || (business?.venues.length === 0 && !link.venueId) ? business : undefined;
}

/**
 * The restaurant and venue in the address, which the header reads too, so the two never name different ones. Both ids
 * are null when the address names nothing; a broken link has empty ids, which match nothing.
 */
export function useOwnedLink() {
  const params = useSearchParams();
  const [held, setHeld] = useState(false);
  const one = (name: string) => { const all = params.getAll(name); return all.length > 1 ? all : all[0]; };
  const scope = venueScopeFromParams({ businessId: one("businessId"), venueId: one("venueId"), tenantId: one("tenantId") });

  /** Changes the address without a request to the server, so the page and the header follow at once on a slow connection. */
  function open(businessId: string, venueId?: string) {
    setHeld(false);
    window.history.replaceState(null, "", hrefFor(businessId, venueId));
  }
  /** The same for a choice someone made: unsaved typing or a send on its way keeps the page where it is. */
  function choose(businessId: string, venueId?: string) {
    if (requestWorkspaceNavigation(hrefFor(businessId, venueId))) open(businessId, venueId);
    else setHeld(true);
  }
  return { businessId: scope?.businessId ?? null, venueId: scope?.venueId ?? null, /** A choice was refused, so the page says why. */ held, open, choose };
}

function hrefFor(businessId: string, venueId?: string): string {
  return `${window.location.pathname}?${new URLSearchParams({ businessId, ...(venueId ? { venueId } : {}) })}`;
}

export const UNFINISHED = "This page has something unfinished. Save or clear it, then choose again.";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import type { SetupStatus } from "@/domains/setup/onboarding-contract";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { venueScopeFromParams } from "@/lib/pilot/venue-params";

type Business = SetupStatus["owned"][number];
type Venue = Business["venues"][number];
/** A choice was refused, the address changed while the page was held, another page is opening, or a new venue wasn't opened. */
export type LinkNotice = "unfinished" | "moved" | "leaving" | "added";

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
 * Back and Forward change the address without asking. While something here is typed or being sent the page keeps what
 * it shows, says so, and sends nothing until the person chooses. `person` changes with the session and the account, `owns` says whether a
 * selection is this person's to open, and `held` counts what keeps the page where it is.
 */
export function useOwnedLink(person: string, owns: (link: { businessId: string | null; venueId: string | null }) => boolean, held: number) {
  const pathname = usePathname(), live = useSearchParams().toString();
  const [shown, setShown] = useState(live);
  const [notice, setNotice] = useState<LinkNotice | null>(null);
  const params = new URLSearchParams(shown);
  const one = (name: string) => { const all = params.getAll(name); return all.length > 1 ? all : all[0]; };
  const scope = venueScopeFromParams({ businessId: one("businessId"), venueId: one("venueId"), tenantId: one("tenantId") });
  // A venue left out is empty. One named twice isn't left out, so it may not pass for a restaurant named alone.
  const ids = { businessId: scope?.businessId ?? null, venueId: params.getAll("venueId").length > 1 ? "named twice" : scope?.venueId ?? null };
  const owned = owns(ids);
  // The words were about an earlier address. If the page is still held, the effect below says so again. What was kept
  // for an earlier person, or at a place that stopped being theirs, goes: the page starts from the address.
  const [last, setLast] = useState({ person, live, owned });
  if (last.person !== person || last.live !== live || last.owned !== owned) {
    setLast({ person, live, owned });
    const gone = last.person !== person || (last.owned && !owned);
    if (gone) setShown(live);
    if (gone || last.live !== live) setNotice(null);
  }
  if (notice === "unfinished" && held === 0) setNotice(null);
  /** Grows with each send refused below, so the words that say why come to the person. */
  const [refused, setRefused] = useState(0);
  const inStep = () => window.location.pathname === pathname && addressQuery() === shown;
  useEffect(() => {
    // `live` only says that the address changed. The address itself is newer when this page has just changed it.
    let alive = true;
    queueMicrotask(() => {
      const now = addressQuery();
      if (!alive || window.location.pathname !== pathname || now === shown) return;
      if (requestWorkspaceNavigation(`${pathname}?${now}`)) { setShown(now); setNotice(null); } else setNotice("moved");
    });
    // Back and then Forward can end where the page already is, which changes nothing above.
    const back = () => { if (window.location.pathname === pathname && addressQuery() === shown) setNotice((value) => value === "moved" || value === "leaving" ? null : value); };
    window.addEventListener("popstate", back);
    return () => { alive = false; window.removeEventListener("popstate", back); };
  }, [live, pathname, shown, person]);

  /** Forms ask this before anything else about a send: none leaves while the address names another place than the one shown. */
  function maySend(): boolean {
    if (inStep()) return true;
    setNotice(window.location.pathname === pathname ? "moved" : "leaving");
    setRefused((value) => value + 1);
    return false;
  }
  /** Changes the address without a request to the server, so the page and the header follow at once on a slow connection. */
  function show(query: string) {
    // Another page is on its way, and its address isn't this one's to change.
    if (window.location.pathname !== pathname) return;
    setShown(query);
    setNotice(null);
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  }
  const open = (businessId: string, venueId?: string) => show(queryFor(businessId, venueId));
  /** The same for a choice someone made: unsaved typing or a send on its way keeps the page where it is. */
  function choose(businessId: string, venueId?: string) {
    if (requestWorkspaceNavigation(`${pathname}?${queryFor(businessId, venueId)}`)) open(businessId, venueId);
    else setNotice((value) => value ?? "unfinished");
  }
  /**
   * Opens a place just made, if the page is still where that started and nothing else here is unfinished. Another venue
   * empties Ask Terroir, so nothing opens by itself under a dialog.
   */
  function openMade(made: { businessId: string; venueId: string; from: string }) {
    if (made.from !== shown || !inStep()) return;
    if (!document.querySelector('[role="dialog"][aria-modal="true"]') && requestWorkspaceNavigation(`${pathname}?${queryFor(made.businessId, made.venueId)}`)) open(made.businessId, made.venueId);
    else setNotice("added");
  }
  /** After Back or Forward: the address returns to what the page shows, or the page follows it if nothing holds it. */
  const stay = () => show(shown);
  const follow = () => { const now = addressQuery(); if (requestWorkspaceNavigation(`${pathname}?${now}`)) show(now); };
  return { ...ids, /** Why the page stayed where it is. */ notice, /** What the page shows, as an address query. */ shown, refused, maySend, choose, openMade, stay, follow };
}

const addressQuery = () => new URLSearchParams(window.location.search).toString();
const queryFor = (businessId: string, venueId?: string) => new URLSearchParams({ businessId, ...(venueId ? { venueId } : {}) }).toString();

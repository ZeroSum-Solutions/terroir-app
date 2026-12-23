"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { isBrokenVenueLink } from "@/lib/pilot/venue-params";
import { BrokenVenueLink } from "../broken-venue-link";
import { CARD, PRIMARY_LINK, sendSetup, useSessionRevision } from "../setup/setup-api";
import type { VenueChoice } from "./list-api";
import { ListWorkspace } from "./list-workspace";

/** The wine list of one venue. Without a venue in the address the person picks one of their own; a broken address is refused. */
export function ListClient({ initialScope }: { initialScope?: VenueChoice }) {
  const session = useSessionRevision();
  // An address may be typed in capitals; every answer names the venue in small letters.
  const businessId = initialScope?.businessId.toLowerCase(), venueId = initialScope?.venueId.toLowerCase();
  const venue = useMemo(() => businessId && venueId ? { businessId, venueId } : null, [businessId, venueId]);
  if (isBrokenVenueLink(initialScope)) return <BrokenVenueLink />;
  if (!venue) return <VenuePicker key={session.changes} />;
  return <ListWorkspace key={`${session.changes}:${venue.businessId}:${venue.venueId}`} venue={venue} checks={session.checks} />;
}

type Venue = Extract<WorkspaceContext, { kind: "business" }>;
function VenuePicker() {
  const [state, setState] = useState<{ kind: "loading" } | { kind: "message"; message: string; signIn: boolean } | { kind: "ready"; venues: Venue[] }>({ kind: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    void sendSetup("/api/pilot/workspaces", workspacesSchema, { signal: controller.signal }).then((sent) => {
      if (controller.signal.aborted) return;
      setState(sent.ok ? { kind: "ready", venues: sent.data.contexts.filter((item): item is Venue => item.kind === "business") }
        : { kind: "message", message: sent.message, signIn: sent.status === 401 });
    });
    return () => controller.abort();
  }, []);
  if (state.kind === "loading") return <p role="status" className="text-control text-ink-soft">Loading your venues…</p>;
  if (state.kind === "message") return <p role="alert" className="text-control text-risk-ink">{state.message} {state.signIn ? <Link href="/login" className="underline focus-ring">Sign in</Link> : null}</p>;
  if (state.venues.length === 0) return <div className={CARD}><p className="text-control">You don&apos;t have a restaurant here yet.</p><Link href="/pilot/setup" className={`mt-md ${PRIMARY_LINK}`}>Set up your restaurant</Link></div>;
  return (
    <section className={CARD} aria-labelledby="pick-venue">
      <h2 id="pick-venue" className="font-serif text-subheading">Choose a venue</h2>
      <ul className="mt-sm grid gap-xs">
        {state.venues.map((item) => <li key={item.venueId}><Link className="inline-flex min-h-11 items-center text-control underline focus-ring"
          href={`/pilot/list?${new URLSearchParams({ businessId: item.tenantId, venueId: item.venueId })}`}>{item.tenantName}, {item.venueName}</Link></li>)}
      </ul>
    </section>
  );
}

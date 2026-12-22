"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { setupStatusSchema, type SetupStatus } from "@/domains/setup/onboarding-contract";
import { workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { CreateRestaurantForm } from "./create-restaurant-form";
import { NextSteps } from "./next-steps";
import { CARD, PRIMARY_LINK, sendSetup, useSessionRevision } from "./setup-api";
import { AddVenueForm, VenueEditor } from "./venue-panel";
import { WineEntry } from "./wine-entry";

type Load =
  | { kind: "loading" } | { kind: "signed-out" }
  | { kind: "unavailable"; message: string }
  | { kind: "ready"; status: SetupStatus; contexts: WorkspaceContext[]; session: number };

/**
 * The page follows what the server says the account has, so a reload, another tab or a lost answer resumes at the
 * right step. Only unsent typing and request keys are kept in this browser tab.
 */
export function SetupClient() {
  const session = useSessionRevision();
  const [reload, setReload] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [venueId, setVenueId] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const status = await sendSetup("/api/pilot/setup", setupStatusSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!status.ok) {
        setLoad(status.status === 401 ? { kind: "signed-out" } : { kind: "unavailable", message: status.message });
        return;
      }
      let contexts: WorkspaceContext[] = [];
      if (status.data.owned.length > 0) {
        const workspaces = await sendSetup("/api/pilot/workspaces", workspacesSchema, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (workspaces.ok) contexts = workspaces.data.contexts;
      }
      setLoad({ kind: "ready", status: status.data, contexts, session: session.changes });
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, reload]);
  const refresh = () => setReload((value) => value + 1);

  if (load.kind === "loading" || (load.kind === "ready" && load.session !== session.changes)) return <p role="status" className="text-control text-ink-soft">Loading your setup…</p>;
  if (load.kind === "signed-out") return <p className="text-control">Sign in to set up your restaurant. <Link href="/login" className="underline focus-ring">Sign in</Link></p>;
  if (load.kind === "unavailable") return <p role="alert" className="text-control text-risk-ink">{load.message} Reload the page to try again.</p>;
  const { status, contexts } = load;
  if (status.actor === "disabled") return <p role="alert" className={CARD}>This account is turned off. Ask the restaurant&apos;s owner to check it.</p>;

  const business = status.owned[0];
  if (!business) {
    return (
      <div className="grid gap-lg">
        {status.otherAccess ? (
          <section className={CARD}>
            <h2 className="font-serif text-subheading">You already work with a restaurant</h2>
            <p className="mt-xs text-control text-ink-soft">This account can already open a restaurant someone else set up. Create your own only if you run a different one.</p>
            <Link href="/pilot" className={`mt-md ${PRIMARY_LINK}`}>Open my restaurant</Link>
          </section>
        ) : null}
        <CreateRestaurantForm onCreated={refresh} />
      </div>
    );
  }

  const venue = business.venues.find((item) => item.venueId === venueId) ?? business.venues[0];
  if (!venue) return <p role="alert" className="text-control text-risk-ink">This restaurant has no venue this page can show. Reload the page to try again.</p>;
  const context = contexts.find((item) => item.kind === "business" && item.tenantId === business.businessId && item.venueId === venue.venueId);
  return (
    <div className="grid gap-xl">
      <section className={CARD} aria-labelledby="setup-restaurant">
        <p className="text-micro uppercase tracking-wide text-accent">Step 1 of 3 · Done</p>
        <h2 id="setup-restaurant" className="mt-xs font-serif text-subheading break-words">{business.businessName}</h2>
        {business.venues.length > 1 ? (
          <label className="mt-md block text-control">Venue
            <select className="mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring" value={venue.venueId} onChange={(event) => setVenueId(event.target.value)}>
              {business.venues.map((item) => <option key={item.venueId} value={item.venueId}>{item.venueName}</option>)}
            </select>
          </label>
        ) : null}
        <div className="mt-md"><VenueEditor key={venue.venueId} businessId={business.businessId} venue={venue} onSaved={refresh} /></div>
        <details className="mt-lg border-t border-rule pt-md">
          <summary className="flex min-h-11 cursor-pointer items-center text-control font-medium focus-ring">Add another venue</summary>
          <div className="mt-sm"><AddVenueForm businessId={business.businessId} venueCount={business.venues.length} onAdded={(id) => { setVenueId(id); refresh(); }} /></div>
        </details>
      </section>

      <section className={CARD} aria-labelledby="setup-wines">
        <p className="text-micro uppercase tracking-wide text-accent">Step 2 of 3{venue.listedWines > 0 ? " · Done" : ""}</p>
        <h2 id="setup-wines" className="mt-xs font-serif text-subheading">Your wine list</h2>
        <p className="mt-xs text-control text-ink-soft">
          {venue.listedWines > 0
            ? `${venue.listedWines} ${venue.listedWines === 1 ? "wine is" : "wines are"} on the list for ${venue.venueName}. Add more any time.`
            : `Add the wines you buy for ${venue.venueName}. Deliveries can only bring in wines that are on this list.`}
        </p>
        <div className="mt-md"><WineEntry key={venue.venueId} businessId={business.businessId} venueId={venue.venueId} venueName={venue.venueName} onSaved={refresh} /></div>
      </section>

      <section aria-labelledby="setup-next" className="grid gap-md">
        <p className="text-micro uppercase tracking-wide text-accent">Step 3 of 3</p>
        <h2 id="setup-next" className="font-serif text-subheading">Start using Terroir</h2>
        {context
          ? <NextSteps context={context} listedWines={venue.listedWines} />
          : <p role="alert" className="text-control text-risk-ink">Your new venue isn&apos;t showing yet. Reload the page in a moment.</p>}
        <Link href="/pilot/team" className="inline-flex min-h-11 items-center text-control underline focus-ring">Give your team access</Link>
      </section>
    </div>
  );
}

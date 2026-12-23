"use client";

import Link from "next/link";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { useEffect, useState } from "react";
import { setupStatusViewSchema, type SetupStatusView } from "@/domains/setup/onboarding-contract";
import { workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { CreateRestaurantForm } from "./create-restaurant-form";
import { NextSteps } from "./next-steps";
import { CARD, INPUT, PRIMARY_LINK, clearSetupStorage, sendSetup, useSessionRevision, type Refused } from "./setup-api";
import { AddVenueForm, VenueEditor } from "./venue-panel";
import { WineEntry } from "./wine-entry";

type Load =
  | { kind: "loading" } | { kind: "signed-out" }
  | { kind: "unavailable"; message: string }
  | { kind: "ready"; status: SetupStatusView; contexts: WorkspaceContext[]; session: number; asked: number };

/**
 * The page follows what the server says the account has, so a reload, another tab or a lost answer resumes at the
 * right step. Only unsent typing and request keys are kept in this browser tab, under the account the server named:
 * anything another account left is removed first, and the forms start over whenever the account differs.
 */
export function SetupClient() {
  const session = useSessionRevision();
  const [reload, setReload] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [businessId, setBusinessId] = useState<string | null>(null);
  const [venueId, setVenueId] = useState<string | null>(null);
  useEffect(() => {
    // Coming back to the tab only reads again: when that takes too long, the page someone may be typing in stays.
    const failed = (sent: Refused) => setLoad((shown) => sent.code === "TIMEOUT" && shown.kind === "ready" && shown.session === session.changes && shown.asked === reload ? shown
      : sent.status === 401 ? { kind: "signed-out" } : { kind: "unavailable", message: sent.message });
    const controller = new AbortController();
    void (async () => {
      const status = await sendSetup("/api/pilot/setup", setupStatusViewSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (status.ok) clearSetupStorage(status.data.accountId);
      if (!status.ok) { failed(status); return; }
      let contexts: WorkspaceContext[] | null = [];
      if (status.data.owned.length > 0) {
        const workspaces = await sendSetup("/api/pilot/workspaces", workspacesSchema, { signal: controller.signal });
        if (controller.signal.aborted) return;
        contexts = workspaces.ok ? workspaces.data.contexts : workspaces.code === "TIMEOUT" ? null : [];
      }
      // When only the workspaces are slow to answer, the next steps already on the page stay as they were.
      setLoad((shown) => ({ kind: "ready", status: status.data, session: session.changes, asked: reload,
        contexts: contexts ?? (shown.kind === "ready" && shown.session === session.changes && shown.status.accountId === status.data.accountId ? shown.contexts : []) }));
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, reload]);
  const refresh = () => setReload((value) => value + 1);

  if (load.kind === "loading" || (load.kind === "ready" && load.session !== session.changes)) return <p role="status" className="text-control text-ink-soft">Loading your setup…</p>;
  if (load.kind === "signed-out") return <p className="text-control">Sign in to set up your restaurant. <Link href="/login" className="underline focus-ring">Sign in</Link></p>;
  if (load.kind === "unavailable") return (
    <div className="grid justify-items-start gap-md">
      <p role="alert" className="text-control text-risk-ink">{load.message}</p>
      <PressButton onClick={() => { setLoad({ kind: "loading" }); refresh(); }}>Try again</PressButton>
    </div>
  );
  const { status, contexts } = load;
  const account = status.accountId;
  if (status.actor === "disabled") return <p role="alert" className={CARD}>This account is turned off. Ask the restaurant&apos;s owner to check it.</p>;

  const business = status.owned.find((item) => item.businessId === businessId) ?? status.owned[0];
  if (!business) {
    return (
      <div key={account} className="grid gap-lg">
        {status.otherAccess ? (
          <section className={CARD}>
            <h2 className="font-serif text-subheading">You already work with a restaurant</h2>
            <p className="mt-xs text-control text-ink-soft">This account can already open a restaurant someone else set up. Create your own only if you run a different one.</p>
            <Link href="/pilot" className={`mt-md ${PRIMARY_LINK}`}>Open my restaurant</Link>
          </section>
        ) : (
          <p className="text-control text-ink-soft">Joining a restaurant that already uses Terroir? Ask its owner to give your email address access, then reload this page. Only create one here if it&apos;s yours.</p>
        )}
        <CreateRestaurantForm account={account} onCreated={refresh} />
      </div>
    );
  }

  const venue = business.venues.find((item) => item.venueId === venueId) ?? business.venues[0];
  if (!venue) return <p role="alert" className="text-control text-risk-ink">This restaurant has no venue this page can show. Reload the page to try again.</p>;
  const context = contexts.find((item) => item.kind === "business" && item.tenantId === business.businessId && item.venueId === venue.venueId);
  return (
    <div key={account} className="grid gap-xl">
      <section className={CARD} aria-labelledby="setup-restaurant">
        <p className="text-micro uppercase tracking-wide text-accent">Step 1 of 3 · Done</p>
        <h2 id="setup-restaurant" className="mt-xs font-serif text-subheading break-words">{business.businessName}</h2>
        {status.owned.length > 1 ? (
          <label className="mt-md block text-control">Restaurant
            <SelectField className={INPUT} value={business.businessId} onChange={(event) => { setBusinessId(event.target.value); setVenueId(null); }}>
              {status.owned.map((item) => <option key={item.businessId} value={item.businessId}>{item.businessName}</option>)}
            </SelectField>
          </label>
        ) : null}
        {business.venues.length > 1 ? (
          <label className="mt-md block text-control">Venue
            <SelectField className={INPUT} value={venue.venueId} onChange={(event) => setVenueId(event.target.value)}>
              {business.venues.map((item) => <option key={item.venueId} value={item.venueId}>{item.venueName}</option>)}
            </SelectField>
          </label>
        ) : null}
        <div className="mt-md"><VenueEditor key={venue.venueId} businessId={business.businessId} venue={venue} onSaved={refresh} /></div>
        <details className="mt-lg border-t border-rule pt-md">
          <summary className="flex min-h-11 cursor-pointer items-center text-control font-medium focus-ring">Add another venue</summary>
          <div className="mt-sm"><AddVenueForm key={business.businessId} account={account} businessId={business.businessId} venueCount={business.venues.length} onAdded={(id) => { setVenueId(id); refresh(); }} /></div>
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
        <div className="mt-md"><WineEntry key={venue.venueId} account={account} businessId={business.businessId} venueId={venue.venueId} venueName={venue.venueName} onSaved={refresh} /></div>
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

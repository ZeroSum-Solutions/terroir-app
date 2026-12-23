"use client";

import Link from "next/link";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { setupStatusViewSchema, type SetupStatusView } from "@/domains/setup/onboarding-contract";
import { workspaceHref, workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import { CreateRestaurantForm } from "./create-restaurant-form";
import { confirmedAt, failedAt, heldBy, HeldScreen, mayPass, type Confirmed } from "./held-screen";
import { LinkNotice } from "./link-notice";
import { guarded, NextSteps } from "./next-steps";
import { ownedBusiness, ownedVenue, useOwnedLink } from "./owned-link";
import { CARD, INPUT, NOTHING_UNFINISHED, PRIMARY_LINK, UnfinishedContext, clearSetupStorage, sendSetup, useSessionRevision, type Refused } from "./setup-api";
import { AddVenueForm, VenueEditor } from "./venue-panel";
import { WineEntry } from "./wine-entry";

/** The workspaces read behind the next steps: under way, answered, or failed with these words. */
type Links = { kind: "reading"; again: boolean } | { kind: "read" } | { kind: "failed"; message: string };
type Load =
  | { kind: "loading" } | { kind: "signed-out" }
  | { kind: "unavailable"; message: string }
  | { kind: "ready"; status: SetupStatusView; contexts: WorkspaceContext[]; links: Links; confirmed: Confirmed; session: number };

/**
 * The page follows what the server says the account has, so a reload, another tab or a lost answer resumes at the
 * right step. Only unsent typing and request keys are kept in this browser tab, under the account the server named:
 * anything another account left is removed first, and the forms start over whenever the account differs.
 */
export function SetupClient() {
  const session = useSessionRevision();
  const [reload, setReload] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [again, setAgain] = useState(0);
  /** Grows when the person asks to drop what they typed. */
  const [cleared, setCleared] = useState(0);
  const [unfinished, setUnfinished] = useState(NOTHING_UNFINISHED);
  const link = useOwnedLink(`${session.changes}:${load.kind === "ready" ? load.status.accountId : ""}`,
    (ids) => load.kind === "ready" && load.status.actor !== "disabled" && !!ownedVenue(ownedBusiness(load.status.owned, ids.businessId), ids.venueId), unfinished.held);
  useEffect(() => {
    // Coming back to the tab only reads again. Until that says whose page this is, the page is held out of sight.
    const failed = (sent: Refused) => setLoad((shown) => mayPass(sent) && shown.kind === "ready" && shown.session === session.changes
      ? { ...shown, confirmed: failedAt(session.checks, sent.message) }
      : sent.status === 401 ? { kind: "signed-out" } : { kind: "unavailable", message: sent.message });
    const controller = new AbortController();
    void (async () => {
      const status = await sendSetup("/api/pilot/setup", setupStatusViewSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (status.ok) clearSetupStorage(status.data.accountId);
      if (!status.ok) { failed(status); return; }
      const { accountId, owned } = status.data;
      // Shown before the next read: another account's page goes now, and the same account's comes back.
      setLoad((shown) => {
        const same = shown.kind === "ready" && shown.session === session.changes && shown.status.accountId === accountId ? shown : null;
        return { kind: "ready", status: status.data, contexts: same?.contexts ?? [], confirmed: confirmedAt(session.checks), session: session.changes,
          links: owned.length > 0 ? { kind: "reading", again: same !== null && (same.links.kind === "failed" || same.links.kind === "reading" && same.links.again) } : { kind: "read" } };
      });
      if (owned.length === 0) return;
      const workspaces = await sendSetup("/api/pilot/workspaces", workspacesSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!workspaces.ok && workspaces.status === 401) { setLoad({ kind: "signed-out" }); return; }
      // When only the workspaces are slow to answer, the next steps already on the page stay as they were.
      setLoad((shown) => shown.kind !== "ready" ? shown : workspaces.ok
        ? { ...shown, contexts: workspaces.data.contexts, links: { kind: "read" } }
        : { ...shown, contexts: workspaces.code === "TIMEOUT" ? shown.contexts : [], links: { kind: "failed", message: workspaces.message } });
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, reload, again]);
  const refresh = () => setReload((value) => value + 1);
  /** A place just made, where its form was sent from, and for whom. It opens once a list that has it was read. */
  const pending = useRef<{ businessId: string; venueId: string; from: string; account: string; session: number } | null>(null);
  const openNew = (place: { businessId: string; venueId: string }) => {
    if (load.kind === "ready") pending.current = { ...place, from: link.shown, account: load.status.accountId, session: load.session };
    refresh();
  };
  useEffect(() => {
    const made = pending.current;
    if (!made || load.kind !== "ready" || heldBy(load.confirmed, session.checks)) return;
    const mine = made.account === load.status.accountId && made.session === load.session;
    if (mine && !ownedVenue(ownedBusiness(load.status.owned, made.businessId), made.venueId)) return;
    pending.current = null;
    if (mine) link.openMade(made);
  }, [load, session.checks, link]);
  // Unlike `refresh`, this follows no change, so what was typed is kept if it fails too.
  const checkAgain = () => {
    setLoad((shown) => shown.kind !== "ready" ? shown : { ...shown, confirmed: { ...shown.confirmed, failed: null }, links: { kind: "reading", again: true } });
    setAgain((value) => value + 1);
  };

  if (load.kind === "loading" || (load.kind === "ready" && load.session !== session.changes)) return <p role="status" className="text-control text-ink-soft">Loading your setup…</p>;
  if (load.kind === "signed-out") return <p className="text-control">Sign in to set up your restaurant. <Link href="/login" className="underline focus-ring">Sign in</Link></p>;
  if (load.kind === "unavailable") return (
    <div className="grid justify-items-start gap-md">
      <p role="alert" className="text-control text-risk-ink">{load.message}</p>
      <PressButton onClick={() => { setLoad({ kind: "loading" }); refresh(); }}>Try again</PressButton>
    </div>
  );
  const { status, contexts, links } = load;
  const page = (content: ReactNode) => <UnfinishedContext value={setUnfinished}><HeldScreen held={heldBy(load.confirmed, session.checks)} onRetry={checkAgain} onClear={unfinished.typed > 0 ? () => setCleared((value) => value + 1) : undefined}><LinkNotice link={link} held={unfinished.held} />{content}</HeldScreen></UnfinishedContext>;
  const account = status.accountId;
  if (status.actor === "disabled") return page(<p role="alert" className={CARD}>This account is turned off. Ask the restaurant&apos;s owner to check it.</p>);

  if (status.owned.length === 0) {
    return page(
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
        <CreateRestaurantForm account={account} cleared={cleared} maySend={link.maySend} onCreated={(made) => (made ? openNew(made) : refresh())} />
      </div>,
    );
  }

  const business = ownedBusiness(status.owned, link.businessId);
  const venue = ownedVenue(business, link.venueId);
  if (!business || !venue) {
    // The header may name another restaurant here, so nothing is opened in its place until someone chooses.
    const choices = status.owned.flatMap((item) => item.venues.map((place) => ({ ...place, business: item })));
    return page(
      <div className="grid gap-md">
        <p role="alert" className={CARD}>{business?.venues.length === 0 ? "This restaurant has no venue this page can show. Reload the page to try again." : choices.length === 0 ? "This link doesn’t name a venue you own. None of your restaurants has one this page can show. Reload the page to try again." : "This link doesn’t name a venue you own. Choose the one to set up."}</p>
        {choices.length > 0 ? (
          <label className="block text-control">Venue
            <SelectField className={INPUT} value="" onChange={(event) => { const next = choices.find((item) => item.venueId === event.target.value); if (next) link.choose(next.business.businessId, next.venueId); }}>
              <option value="" disabled>Choose a venue</option>
              {choices.map((item) => <option key={item.venueId} value={item.venueId}>{status.owned.length > 1 ? `${item.venueName}, ${item.business.businessName}` : item.venueName}</option>)}
            </SelectField>
          </label>
        ) : null}
      </div>,
    );
  }
  const team = `/pilot/team?${new URLSearchParams({ businessId: business.businessId, venueId: venue.venueId })}`;
  const context = contexts.find((item) => item.kind === "business" && item.tenantId === business.businessId && item.venueId === venue.venueId);
  return page(
    <div key={account} className="grid gap-xl">
      <section className={CARD} aria-labelledby="setup-restaurant">
        <p className="text-micro uppercase tracking-wide text-accent">Step 1 of 3 · Done</p>
        <h2 id="setup-restaurant" className="mt-xs font-serif text-subheading break-words">{business.businessName}</h2>
        {status.owned.length > 1 ? (
          <label className="mt-md block text-control">Restaurant
            <SelectField className={INPUT} value={business.businessId} onChange={(event) => link.choose(event.target.value, ownedBusiness(status.owned, event.target.value)?.venues[0]?.venueId)}>
              {status.owned.map((item) => <option key={item.businessId} value={item.businessId}>{item.businessName}</option>)}
            </SelectField>
          </label>
        ) : null}
        {business.venues.length > 1 ? (
          <label className="mt-md block text-control">Venue
            <SelectField className={INPUT} value={venue.venueId} onChange={(event) => link.choose(business.businessId, event.target.value)}>
              {business.venues.map((item) => <option key={item.venueId} value={item.venueId}>{item.venueName}</option>)}
            </SelectField>
          </label>
        ) : null}
        <div className="mt-md"><VenueEditor key={venue.venueId} businessId={business.businessId} venue={venue} cleared={cleared} maySend={link.maySend} onSaved={refresh} /></div>
        <details className="mt-lg border-t border-rule pt-md">
          <summary className="flex min-h-11 cursor-pointer items-center text-control font-medium focus-ring">Add another venue</summary>
          <div className="mt-sm"><AddVenueForm key={business.businessId} account={account} businessId={business.businessId} venueCount={business.venues.length} cleared={cleared} maySend={link.maySend} onAdded={(id) => openNew({ businessId: business.businessId, venueId: id })} /></div>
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
        <div className="mt-md"><WineEntry key={venue.venueId} account={account} businessId={business.businessId} venueId={venue.venueId} venueName={venue.venueName} cleared={cleared} maySend={link.maySend} onSaved={refresh} /></div>
      </section>

      <section aria-labelledby="setup-next" className="grid gap-md">
        <p className="text-micro uppercase tracking-wide text-accent">Step 3 of 3</p>
        <h2 id="setup-next" className="font-serif text-subheading">Start using Terroir</h2>
        {context
          ? <NextSteps context={context} listedWines={venue.listedWines} />
          : (
            <div className="grid justify-items-start gap-md">
              {links.kind === "reading"
                ? <p role="status" className="text-control text-ink-soft">Loading your next steps…</p>
                : <p role="alert" className="text-control text-risk-ink">{links.kind === "failed" ? links.message : "Your new venue isn't showing yet. Try again in a moment."}</p>}
              {links.kind !== "reading" || links.again ? <PressButton onClick={checkAgain}>Try again</PressButton> : null}
            </div>
          )}
        {context ? <Link href={workspaceHref("/pilot/setup/venue", context)} onClick={guarded(workspaceHref("/pilot/setup/venue", context))} className="inline-flex min-h-11 items-center text-control underline focus-ring">Set this venue&apos;s time zone and currency</Link> : null}
        <Link href={team} onClick={guarded(team)} className="inline-flex min-h-11 items-center text-control underline focus-ring">Give your team access</Link>
      </section>
    </div>,
  );
}

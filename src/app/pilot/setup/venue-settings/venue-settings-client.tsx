"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { SelectField } from "@/components/terroir-ui/select-field";
import { selectedWorkspace, workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import type { VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import { sameScope } from "@/domains/pilot/venue-settings/save-request";
import { signedInAccountSchema } from "@/lib/pilot/account-contract";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { CARD, clearSetupStorage, INPUT, PRIMARY_LINK, sendSetup, useSessionRevision } from "../setup-api";
import { readSettings } from "./settings-api";
import { VenueSettingsPanel } from "./venue-settings-panel";

/** How often the venues and settings are read while the account keeps changing between them. */
const MAX_TRIES = 3;
type Venue = Extract<WorkspaceContext, { kind: "business" }>;
type Load =
  | { kind: "loading" } | { kind: "signed-out" } | { kind: "no-venue" } | { kind: "unavailable"; message: string }
  | { kind: "choose"; venues: Venue[]; session: number }
  | { kind: "ready"; venues: Venue[]; venue: Venue; settings: VenueSettingsView; session: number; query: string };

/**
 * One venue's settings for anyone who works there; only an owner can change them. The venue comes from the address, or
 * is the only one there is. With several and none named, the person picks: nothing is chosen for them.
 *
 * The page holds the one copy of what is stored. Reads and saves are numbered in the order they are asked for, and an
 * answer older than the one shown is dropped, so a slow read never brings back what a newer answer replaced.
 */
export function VenueSettingsClient() {
  const session = useSessionRevision();
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const [held, setHeld] = useState(false);
  const letGo = useCallback(() => setHeld(false), []);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const query = params.toString();
  const page = `${session.changes}|${query}`;
  const asked = useRef(0);
  const shown = useRef<{ page: string; order: number; settings: VenueSettingsView } | null>(null);
  const current = useRef(page);

  /**
   * Takes an answer if nothing newer is shown on this page, and gives back what the page shows now. The only venue can
   * change under the same address. Versions of two venues say nothing about each other, so the venue the page has just
   * `opened` is always taken, and a late answer about another one never is.
   */
  function take(on: string, order: number, settings: VenueSettingsView, opened = false): VenueSettingsView {
    const last = shown.current;
    const newer = !last || last.page !== on || (sameScope(last.settings, settings)
      ? last.order < order && (last.settings.accountId !== settings.accountId || last.settings.settingsVersion <= settings.settingsVersion)
      : opened);
    if (newer) shown.current = { page: on, order, settings };
    return newer ? settings : last.settings;
  }

  useEffect(() => {
    current.current = page;
    const controller = new AbortController();
    void (async () => {
      // A check that got no answer (offline, busy) leaves the page as it is, so nobody's choices are lost to it.
      const fail = (sent: { status: number; message: string }) => setLoad((previous) => {
        if (sent.status === 401) return { kind: "signed-out" };
        const same = previous.kind === "ready" && `${previous.session}|${previous.query}` === page;
        return same && (sent.status === 0 || sent.status >= 500) ? previous : { kind: "unavailable", message: sent.message };
      });
      // The list of venues doesn't say whose it is. It is used only between two answers that name the same account.
      let account = shown.current?.page === page ? shown.current.settings.accountId : null;
      if (account === null) {
        const signedIn = await sendSetup("/api/pilot/account", signedInAccountSchema, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!signedIn.ok) { fail(signedIn); return; }
        account = signedIn.data.accountId;
      }
      for (let tries = 0; tries < MAX_TRIES; tries += 1) {
        const listed = await sendSetup("/api/pilot/workspaces", workspacesSchema, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!listed.ok) { fail(listed); return; }
        const venues = listed.data.contexts.filter((context): context is Venue => context.kind === "business");
        if (venues.length === 0) { setLoad({ kind: "no-venue" }); return; }
        const venue = selectedWorkspace(venues, new URLSearchParams(query));
        if (!venue || venue.kind !== "business") { setLoad({ kind: "choose", venues, session: session.changes }); return; }
        const order = asked.current += 1;
        const settings = await readSettings({ businessId: venue.tenantId, venueId: venue.venueId }, null, controller.signal);
        if (controller.signal.aborted) return;
        // A refusal may be about the earlier account's venue, so it is said as it is: nothing of either is shown.
        if (!settings.ok) { fail(settings); return; }
        if (settings.data.accountId === account) {
          // What another account left in this tab goes before anything of this one is shown.
          clearSetupStorage(account);
          setLoad({ kind: "ready", venues, venue, settings: take(page, order, settings.data, true), session: session.changes, query });
          return;
        }
        account = settings.data.accountId;
      }
      fail({ status: 409, message: "Someone else signed in while this page was loading." });
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, query, page]);

  function showSettings(settings: VenueSettingsView) {
    setLoad((previous) => previous.kind === "ready" && `${previous.session}|${previous.query}` === page ? { ...previous, settings } : previous);
  }
  async function refresh(before: VenueSettingsView): Promise<VenueSettingsView | null> {
    const order = asked.current += 1;
    const sent = await readSettings(before, before.accountId);
    if (current.current !== page) return null;
    if (sent.ok) {
      const settings = take(page, order, sent.data);
      showSettings(settings);
      return settings;
    }
    if (sent.status === 401) setLoad({ kind: "signed-out" });
    else if (sent.status >= 400 && sent.status < 500 && sent.status !== 408 && sent.status !== 429) setLoad({ kind: "unavailable", message: sent.message });
    return null;
  }

  // After a session change nothing read for the earlier account stays on screen.
  const outdated = ("session" in load && load.session !== session.changes) || (load.kind === "ready" && load.query !== query);
  if (load.kind === "loading" || outdated) return <p role="status" className="text-control text-ink-soft">Loading venue settings…</p>;
  if (load.kind === "signed-out") return <p className="text-control">Sign in to see venue settings. <Link href="/login" className="underline focus-ring">Sign in</Link></p>;
  if (load.kind === "unavailable") return <p role="alert" className="text-control text-risk-ink">{load.message} Reload the page to try again.</p>;
  if (load.kind === "no-venue") {
    return (
      <section className={CARD}>
        <p className="text-control">Venue settings appear here once you work at a venue.</p>
        <Link href="/pilot/setup" className={`mt-md ${PRIMARY_LINK}`}>Set up your restaurant</Link>
      </section>
    );
  }

  const chosen = load.kind === "ready" ? load.venue : null;
  const severalBusinesses = new Set(load.venues.map((venue) => venue.tenantId)).size > 1;
  function choose(venueId: string) {
    const next = load.kind === "ready" || load.kind === "choose" ? load.venues.find((venue) => venue.venueId === venueId) : undefined;
    if (!next) return;
    const href = `${pathname}?${new URLSearchParams({ businessId: next.tenantId, venueId: next.venueId })}`;
    // Unsaved choices hold the page; the picker then stays on this venue.
    if (requestWorkspaceNavigation(href)) router.replace(href);
    else setHeld(true);
  }
  return (
    <div className="grid gap-xl">
      {load.venues.length > 1 || !chosen ? (
        <label className="block text-control">Venue
          <SelectField className={INPUT} value={chosen?.venueId ?? ""} onChange={(event) => choose(event.target.value)}>
            {chosen ? null : <option value="" disabled>Choose a venue</option>}
            {load.venues.map((venue) => <option key={venue.venueId} value={venue.venueId}>{severalBusinesses ? `${venue.venueName}, ${venue.tenantName}` : venue.venueName}</option>)}
          </SelectField>
        </label>
      ) : null}
      {held ? <p role="status" className="text-control text-ink-soft">This page has something unfinished. Save or undo it, then switch venues.</p> : null}
      {load.kind === "ready" ? (
        <VenueSettingsPanel key={`${load.settings.accountId}:${load.venue.venueId}:${load.settings.canEdit}`} venueName={load.venue.venueName} settings={load.settings}
          refresh={() => refresh(load.settings)} onSignedOut={() => setLoad({ kind: "signed-out" })} onFinished={letGo}
          onSaved={(saved) => {
            const now = take(page, asked.current += 1, saved);
            showSettings(now);
            // The save says nothing about recorded amounts, so those are read again; if that fails the page stays as it is.
            void refresh(saved);
            return now;
          }} />
      ) : null}
    </div>
  );
}

"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { selectedWorkspace, workspacesSchema, type WorkspaceContext } from "@/domains/personas/workspace-context";
import type { VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { confirmedAt, failedAt, heldBy, HeldScreen, mayPass, type Confirmed } from "../held-screen";
import { CARD, clearSetupStorage, INPUT, PRIMARY_LINK, sendSetup, useSessionRevision, type Refused } from "../setup-api";
import { readSettings, sameWhose } from "./settings-api";
import { VenueSettingsPanel } from "./venue-settings-panel";

/** The venues, always with the account they were listed for. */
const listSchema = workspacesSchema.required({ accountId: true });
type Venue = Extract<WorkspaceContext, { kind: "business" }>;
type Load =
  | { kind: "loading" } | { kind: "signed-out"; why: string } | { kind: "no-venue" } | { kind: "unavailable"; message: string }
  | { kind: "choose"; venues: Venue[]; confirmed: Confirmed; session: number; query: string }
  | { kind: "ready"; venues: Venue[]; venue: Venue; settings: VenueSettingsView; confirmed: Confirmed; session: number; query: string };

const DROPPED = "Your unsaved choices were dropped when your access was checked.";
const staffView = (settings: VenueSettingsView): VenueSettingsView => ({ ...settings, canEdit: false, recordedCurrencies: null });

/**
 * One venue's settings for anyone who works there; only an owner can change them. The venue comes from the address, or
 * is the only one there is. With several and none named, the person picks: nothing is chosen for them.
 *
 * The account, business and venue together say what is shown. When any of them changes, the earlier one leaves the
 * screen at once and its late answers are dropped. Every return to the tab hides the page until the same account is
 * confirmed, and keeps the choices made in it.
 */
export function VenueSettingsClient() {
  const session = useSessionRevision();
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const [unfinished, setUnfinished] = useState(false);
  const letGo = useCallback(() => setUnfinished(false), []);
  const [again, setAgain] = useState(0);
  const [cleared, setCleared] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const query = params.toString();
  const page = `${session.changes}|${query}`;
  const asked = useRef(0);
  /**
   * The one copy of what is stored. Set back to null as soon as the page is for someone else, or another venue. `heard`
   * is the last question asked by the time an answer bore out what it says about who may edit.
   */
  const shown = useRef<{ order: number; heard: number; settings: VenueSettingsView } | null>(null);
  const current = useRef({ page, check: session.checks });
  const reading = useRef<AbortController | null>(null);
  /** Grows when the page is closed or refused. A read after a save counts only in the opening it was asked in. */
  const opening = useRef(0);
  /** Whether the form holds unsaved choices, and whose page an access check last dropped some from. */
  const choices = useRef(false);
  const [dropped, setDropped] = useState<{ page: string; settings: VenueSettingsView } | null>(null);
  const onChoices = useCallback((some: boolean) => { choices.current = some; if (some) setDropped(null); }, []);

  /**
   * Takes an answer for what the page shows, and gives back what it shows now. A higher version is newer, whatever was
   * asked first; at the same version the later question is. An answer about anyone or anything else is dropped.
   *
   * Two reads that were on their way at once can disagree about who may edit, and their order doesn't say which is true
   * now. Then the page shows only what staff may see, until one more check, started after both, says otherwise.
   */
  function take(order: number, settings: VenueSettingsView): VenueSettingsView | null {
    const last = shown.current;
    if (!last || !sameWhose(last.settings, settings)) return null;
    const ahead = settings.settingsVersion - last.settings.settingsVersion;
    if (ahead < 0) return last.settings;
    const newer = ahead > 0 || (ahead === 0 && order > last.order);
    const unsure = ahead === 0 && order <= last.heard && settings.canEdit !== last.settings.canEdit;
    const now = unsure ? staffView(settings) : newer ? settings : last.settings;
    shown.current = { order: newer ? order : last.order, heard: settings.canEdit === now.canEdit ? asked.current : last.heard, settings: now };
    setLoad((previous) => previous.kind === "ready" ? { ...previous, settings: now } : previous);
    if (choices.current && !now.canEdit) setDropped({ page: current.current.page, settings: now });
    if (unsure) setAgain((value) => value + 1);
    return now;
  }

  /** Takes the page away. Choices lost to a refusal are remembered; for anyone else signed in, nothing is. */
  const close = useCallback((to: Load, refused = false) => {
    const was = choices.current ? shown.current : null;
    setDropped((last) => !refused ? null : was ? { page: current.current.page, settings: was.settings } : last);
    choices.current = false;
    shown.current = null;
    opening.current += 1;
    setLoad(to);
  }, []);

  useEffect(() => {
    if (current.current.page !== page) choices.current = false;
    current.current = { page, check: session.checks };
    const controller = reading.current = new AbortController();
    const { signal } = controller;
    void (async () => {
      // A check that got no answer (offline, busy) keeps the page, still hidden, so nobody's choices are lost to it.
      const fail = (sent: Refused) => {
        if (sent.status === 401) close({ kind: "signed-out", why: "to see venue settings" });
        else if (mayPass(sent)) setLoad((previous) => (previous.kind === "ready" || previous.kind === "choose") && `${previous.session}|${previous.query}` === page
          ? { ...previous, confirmed: failedAt(session.checks, sent.message) } : { kind: "unavailable", message: sent.message });
        else close({ kind: "unavailable", message: sent.message }, sent.status === 403);
      };
      // Accounts can change between the two reads. So a refusal counts only once the list names the same account again.
      let refused = null as Refused & { accountId: string } | null;
      for (;;) {
        const listed = await sendSetup("/api/pilot/workspaces", listSchema, { signal });
        if (signal.aborted) return;
        if (!listed.ok) { fail(listed); return; }
        const { accountId, contexts } = listed.data;
        if (refused?.accountId === accountId) { fail(refused); return; }
        const venues = contexts.filter((context): context is Venue => context.kind === "business");
        if (shown.current && shown.current.settings.accountId !== accountId) close({ kind: "loading" });
        setDropped((last) => last?.settings.accountId === accountId ? last : null);
        if (venues.length === 0) { close({ kind: "no-venue" }, true); return; }
        const venue = selectedWorkspace(venues, new URLSearchParams(query));
        if (!venue || venue.kind !== "business") { close({ kind: "choose", venues, confirmed: confirmedAt(session.checks), session: session.changes, query }, true); return; }
        const whose = { accountId, businessId: venue.tenantId, venueId: venue.venueId };
        if (shown.current && !sameWhose(shown.current.settings, whose)) close({ kind: "loading" });
        const order = asked.current += 1;
        const settings = await readSettings(whose, signal);
        if (signal.aborted) return;
        if (settings.ok) {
          // What another account left in this tab goes before anything of this one is shown.
          clearSetupStorage(accountId);
          shown.current ??= { order, heard: order, settings: settings.data };
          setLoad({ kind: "ready", venues, venue, settings: take(order, settings.data)!, confirmed: confirmedAt(session.checks), session: session.changes, query });
          return;
        }
        if (refused || settings.status === 401 || mayPass(settings)) { fail(settings); return; }
        if (settings.code === ACCOUNT_CHANGED || settings.status === 403) close({ kind: "loading" }, settings.status === 403);
        refused = { ...settings, accountId };
      }
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, query, page, again, close]);

  async function refresh(before: VenueSettingsView): Promise<VenueSettingsView | null> {
    const order = asked.current += 1, from = opening.current;
    const sent = await readSettings(before);
    if (from !== opening.current || current.current.page !== page || !shown.current || !sameWhose(shown.current.settings, before)) return null;
    if (sent.ok) return take(order, sent.data);
    if (sent.status === 401) gone({ kind: "signed-out", why: "to see what is saved now" });
    else if (!mayPass(sent)) gone({ kind: "unavailable", message: sent.message }, sent.status === 403);
    return null;
  }
  /** Closes the page. No check that is still running can open it again; only one asked from now on. */
  function gone(to: Load, refused = false) {
    reading.current?.abort();
    close(to, refused);
  }
  /**
   * A save was refused for who is asking. The page is hidden until a read asked from now on says it can be shown. A 403
   * also closes the form behind it: this person is not an owner.
   */
  function refuse(message: string, status: number) {
    reading.current?.abort();
    opening.current += 1;
    const staff = status === 403;
    if (staff && choices.current && shown.current) setDropped({ page, settings: shown.current.settings });
    setLoad((previous) => previous.kind === "ready" ? { ...previous, settings: staff ? staffView(previous.settings) : previous.settings, confirmed: failedAt(current.current.check, message) } : previous);
  }
  function checkAgain() {
    setLoad((previous) => previous.kind === "ready" || previous.kind === "choose" ? { ...previous, confirmed: { ...previous.confirmed, failed: null } } : { kind: "loading" });
    setAgain((value) => value + 1);
  }

  // After a session change nothing read for the earlier account stays on screen.
  const outdated = ("session" in load && load.session !== session.changes) || (load.kind === "ready" && load.query !== query);
  const lost = dropped?.page === page && (load.kind !== "ready" || sameWhose(dropped.settings, load.settings));
  const lostNote = lost ? <p role="status" className="text-control text-ink-soft">{DROPPED}</p> : null;
  if (load.kind === "loading" || outdated) return <p role="status" className="text-control text-ink-soft">Loading venue settings…</p>;
  if (load.kind === "signed-out") return <p className="text-control">Sign in {load.why}. <Link href="/login" className="underline focus-ring">Sign in</Link></p>;
  if (load.kind === "unavailable") return (
    <div className="grid justify-items-start gap-md">
      <p role="alert" className="text-control text-risk-ink">{load.message}{lost ? ` ${DROPPED}` : ""}</p>
      <PressButton onClick={checkAgain}>Try again</PressButton>
    </div>
  );
  if (load.kind === "no-venue") {
    return (
      <section className={CARD}>
        {lostNote}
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
    else setUnfinished(true);
  }
  const editing = load.kind === "ready" && load.settings.canEdit;
  const held = heldBy(load.confirmed, session.checks);
  return (
    <HeldScreen held={held} onRetry={checkAgain} onClear={editing ? () => setCleared((value) => value + 1) : undefined} kept={editing ? undefined : lost ? ` ${DROPPED}` : ""}>
      <div className="grid gap-xl">
        {lostNote}
        {load.venues.length > 1 || !chosen ? (
          <label className="block text-control">Venue
            <SelectField className={INPUT} value={chosen?.venueId ?? ""} onChange={(event) => choose(event.target.value)}>
              {chosen ? null : <option value="" disabled>Choose a venue</option>}
              {load.venues.map((venue) => <option key={venue.venueId} value={venue.venueId}>{severalBusinesses ? `${venue.venueName}, ${venue.tenantName}` : venue.venueName}</option>)}
            </SelectField>
          </label>
        ) : null}
        {unfinished ? <p role="status" className="text-control text-ink-soft">This page has something unfinished. Save or undo it, then switch venues.</p> : null}
        {load.kind === "ready" ? (
          <VenueSettingsPanel key={`${load.settings.accountId}:${load.venue.venueId}`} venueName={load.venue.venueName} settings={load.settings}
            hidden={held !== null} cleared={cleared} refresh={() => refresh(load.settings)} onSomeoneElse={(message) => gone({ kind: "unavailable", message })} onRefused={refuse} onSaved={() => setDropped(null)} onFinished={letGo} onChoices={onChoices} />
        ) : null}
      </div>
    </HeldScreen>
  );
}

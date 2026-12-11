"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { bottleHistorySchema, createHistoryUndoRequest, historyUndoEligibility, type BottleHistory as History } from "@/domains/custody/bottle-history";
import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { scopeQuery } from "./physical-client-api";

type Read = { identity: { key: string }; kind: "loaded"; history: History } | { identity: { key: string }; kind: "unavailable" | "denied" };
type Props = { actorUserId: string; scope: CustodyScope; bottleId: string } & (
  { readOnly: true; stateVersion?: never; locked?: never; onUndo?: never }
  | { readOnly?: false; stateVersion: number; locked: boolean; onUndo: (request: PhysicalRequest) => Promise<void> }
);
export function BottleHistory({ actorUserId, scope, bottleId, stateVersion, locked, onUndo, readOnly = false }: Props) {
  const { actorId, tenantId, venueId } = scope;
  const [version, setVersion] = useState(0);
  const [resolved, setResolved] = useState<Read | null>(null);
  const [review, setReview] = useState<{ binding: string; eventId: string; confirmed: boolean } | null>(null);
  const [shown, setShown] = useState(20);
  const key = `${actorUserId}:${actorId}:${tenantId}:${venueId}:${bottleId}:${stateVersion ?? "read-only"}:${readOnly}:${version}`;
  const requestIdentity = useMemo(() => ({ key }), [key]);
  const eventsList = useRef<HTMLOListElement>(null);
  const revealFocus = useRef<{ identity: typeof requestIdentity; offset: number } | null>(null);
  useLayoutEffect(() => {
    const requested = revealFocus.current; revealFocus.current = null;
    if (requested?.identity === requestIdentity && shown > requested.offset) {
      eventsList.current?.children[requested.offset]?.querySelector<HTMLElement>("summary")?.focus();
    }
  }, [requestIdentity, shown]);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/pilot/physical/history${scopeQuery({ businessId: tenantId, venueId })}&bottleId=${encodeURIComponent(bottleId)}`, { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) { setResolved({ identity: requestIdentity, kind: "denied" }); return; }
        const parsed = bottleHistorySchema.safeParse(await response.json());
        if (controller.signal.aborted) return;
        if (!response.ok || !parsed.success || parsed.data.actorUserId !== actorUserId
          || !sameScope(parsed.data.scope, { actorId, tenantId, venueId }) || parsed.data.bottle.bottleId !== bottleId) {
          setResolved({ identity: requestIdentity, kind: "unavailable" }); return;
        }
        setResolved({ identity: requestIdentity, kind: "loaded", history: parsed.data });
      } catch { if (!controller.signal.aborted) setResolved({ identity: requestIdentity, kind: "unavailable" }); }
    })();
    return () => controller.abort();
  }, [actorUserId, actorId, tenantId, venueId, bottleId, requestIdentity]);
  const state = resolved?.identity === requestIdentity ? resolved : null;
  const history = state?.kind === "loaded" ? state.history : null;
  const binding = history ? `${key}:${JSON.stringify(history)}` : "";
  const activeReview = review?.binding === binding ? review : null;
  const chosen = history?.events.find(event => event.eventId === activeReview?.eventId);
  const eligibility = chosen && history ? historyUndoEligibility(history, chosen) : null;
  const refresh = () => { setShown(20); setVersion(value => value + 1); };
  async function submit() {
    if (readOnly || !onUndo || !history || !chosen || !activeReview?.confirmed || locked) return;
    const request = createHistoryUndoRequest(history, chosen.eventId, crypto.randomUUID(), true, actorUserId, scope, bottleId);
    await onUndo(request);
  }
  return <section aria-label="Exact bottle event history" className="space-y-sm">
    <p className="break-all text-control">Physical bottle <span className="font-mono">{bottleId}</span></p>
    <PressButton onClick={refresh} busy={!state}>Refresh bottle history</PressButton>
    {!state ? <p role="status" className="text-control">Loading authenticated bottle history…</p> : null}
    {state?.kind === "denied" ? <p role="status" className="text-control text-risk-ink">History access is no longer assigned. Previous history is hidden.</p> : null}
    {state?.kind === "unavailable" ? <p role="status" className="text-control text-risk-ink">Bottle history is unavailable. No correction can start from this read.</p> : null}
    {history ? <>
      <p className="text-control text-ink-soft">Current read: {history.bottle.status} · {history.bottle.remainingMl}/{history.bottle.capturedCapacityMl} ml · version {history.bottle.stateVersion}{history.retired ? " · retired" : ""}.</p>
      {readOnly ? <p className="text-control text-ink-soft">History browsing is read-only. Service selection and retained work stay unchanged.</p> : null}
      <p className="break-words text-control text-grey">Observed across {history.observation.startedAt} to {history.observation.completedAt}. {readOnly ? "Later activity may change this bottle’s current state. Refresh to read it again." : "The server rechecks every correction; concurrent work can make an offered undo ineligible."}</p>
      {!history.events.length ? <p className="text-control">No events observed for this exact physical bottle.</p> : <ol ref={eventsList} aria-label="Immutable bottle events" className="grid gap-sm">
        {[...history.events].reverse().slice(0, shown).map(event => {
          const eligible = historyUndoEligibility(history, event);
          const reversal = history.events.find(row => row.reversesEventId === event.eventId);
          return <li key={event.eventId} className="min-w-0 rounded-card border border-rule p-sm">
            <p className="text-control font-medium">{event.kind} · {event.before.remainingMl} → {event.after.remainingMl} ml</p>
            <p className="break-words text-control text-grey">Recorded <time dateTime={event.recordedAt}>{event.recordedAt}</time></p>
            <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm focus-ring">Event and reversal details</summary>
              <p className="break-all font-mono">Event {event.eventId}<br />Operation {event.operationKey}<br />Place {event.custodyLocationId}<br />Actor reference {event.actorRef}</p>
              <p className="break-words">Occurred {event.occurredAt} · version {event.before.stateVersion} → {event.after.stateVersion} · {event.before.status} → {event.after.status}</p>
              {event.reversesEventId ? <p className="break-all">Reverses event {event.reversesEventId}.</p> : null}
              {reversal ? <p className="break-all">Reversed by event {reversal.eventId}. Original history remains unchanged.</p> : null}
            </details>
            {!readOnly && eligible.eligible ? <PressButton disabled={locked} onClick={() => setReview({ binding, eventId: event.eventId, confirmed: false })}>Review undo of {eligible.restoreMl} ml · {event.eventId.slice(-6)}</PressButton>
              : !eligible.eligible ? <p className="text-control text-ink-soft">{eligible.reason}</p> : null}
          </li>;
        })}
      </ol>}
      {shown < history.events.length ? <PressButton onClick={event => {
        if (event.detail === 0 && document.activeElement === event.currentTarget) revealFocus.current = { identity: requestIdentity, offset: shown };
        setShown(value => value + 20);
      }}>Show earlier events ({history.events.length - shown} remaining)</PressButton> : null}
      {!readOnly && chosen && eligibility?.eligible && activeReview ? <section aria-label="Review historical undo" className="rounded-card border border-edge p-md">
        <h4 className="font-serif text-subheading">Undo one recorded {chosen.kind}</h4>
        <p className="break-all text-control">Original event {chosen.eventId} · operation {chosen.operationKey}.</p>
        <p className="text-control">Restore the full {eligibility.restoreMl} ml to this same bottle using observed version {history.bottle.stateVersion}. This creates a new audited reversal.</p>
        <label className="mt-sm flex min-h-11 items-center gap-sm text-control"><input type="checkbox" disabled={locked} checked={activeReview.confirmed}
          onChange={event => setReview({ ...activeReview, confirmed: event.target.checked })} />I confirm this same physical bottle is present.</label>
        <PressButton className="mt-sm" disabled={locked || !activeReview.confirmed} onClick={() => void submit()}>Retain and record historical undo</PressButton>
      </section> : null}
      {locked ? <p role="status" className="text-control text-ink-soft">Resolve the current form or retained operation before starting a historical undo.</p> : null}
    </> : null}
  </section>;
}

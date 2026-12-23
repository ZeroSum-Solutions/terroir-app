"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { bottleHistorySchema, createHistoryUndoRequest, endedWholeBottle, historyUndoEligibility, type BottleHistory as History, type BottleHistoryEvent } from "@/domains/custody/bottle-history";
import { sameBottle } from "@/domains/custody/physical-command";
import type { LocatedBottle } from "@/domains/custody/stock-read";
import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { readFetch } from "@/lib/pilot/read-fetch";
import { scopeQuery } from "./physical-client-api";
import { bottleStatusWord, exactTime, readableTime, refsFor, shortRef, timeInSentence } from "./service-words";

type Read = { identity: { key: string }; kind: "loaded"; history: History } | { identity: { key: string }; kind: "unavailable" | "denied" };
type Props = { actorUserId: string; scope: CustodyScope; bottleId: string } & (
  { readOnly: true; shown?: never; locked?: never; lockedReason?: never; revision?: never; refusedUndos?: never; onUndo?: never }
  | { readOnly?: false; /** The bottle and place on the card this history belongs to. */ shown: Pick<LocatedBottle, "bottle" | "custodyLocationId">; locked: boolean; lockedReason?: string;
    /** Changes when an entry is confirmed here. */ revision?: string | null; /** Entries the server refused to undo, by their operation key, and why. */ refusedUndos?: Readonly<Record<string, string>>; onUndo: (request: PhysicalRequest) => Promise<void> }
);
const EVENT_WORD: Record<BottleHistoryEvent["kind"], string> = { open: "Opened", pour: "Pour", waste: "Waste", close: "Closed", undo: "Undo", count: "Count", move: "Moved", write_off: "Written off" };
/** A whole-bottle sale is stored as a pour that emptied a sealed bottle. */
const soldWhole = (event: BottleHistoryEvent) => event.kind === "pour" && endedWholeBottle(event);
const eventWord = (event: BottleHistoryEvent) => soldWhole(event) ? "Sold whole bottle" : EVENT_WORD[event.kind];
/** What an undo takes back: "125 ml pour", "write-off", "whole-bottle sale". */
const undoWord = (event: BottleHistoryEvent, ml: number) => soldWhole(event) ? "whole-bottle sale" : event.kind === "write_off" ? "write-off" : `${ml} ml ${EVENT_WORD[event.kind].toLowerCase()}`;
const REASONS: Record<string, string> = {
  "Service permission is not assigned.": "You can’t undo here: your account doesn’t include Service.",
  "Only the same open, active bottle can receive an undo.": "Can’t undo: this bottle is no longer open.",
  "This event is not in the current history.": "Can’t undo: refresh the history first.",
  "This event already has a reversal.": "Already undone.",
  "The full original amount cannot be restored to this bottle.": "Can’t undo: the bottle doesn’t have room for the full amount.",
  "The bottle changed after this entry.": "Can’t undo: something was recorded for this bottle after this entry.",
};
const reasonWords = (reason: string) => REASONS[reason] ?? "This entry can’t be undone.";

/** Anything recorded or moved since the card was loaded. An undo is only checked against what is on screen. */
function movedOn(history: History, shown: Pick<LocatedBottle, "bottle" | "custodyLocationId">): boolean {
  const place = history.events.at(-1)?.custodyLocationId;
  return !sameBottle(history.bottle, shown.bottle) || place !== undefined && place !== shown.custodyLocationId;
}

export function BottleHistory({ actorUserId, scope, bottleId, shown: card, locked, lockedReason = "Finish or clear the entry above before undoing an earlier one.", revision, refusedUndos = {}, onUndo, readOnly = false }: Props) {
  const { actorId, tenantId, venueId } = scope;
  const [version, setVersion] = useState(0);
  const [resolved, setResolved] = useState<Read | null>(null);
  const [review, setReview] = useState<{ binding: string; eventId: string; confirmed: boolean } | null>(null);
  const [shown, setShown] = useState(20);
  const key = `${actorUserId}:${actorId}:${tenantId}:${venueId}:${bottleId}:${card ? `${card.bottle.stateVersion}:${card.custodyLocationId}:${revision ?? ""}` : "read-only"}:${readOnly}:${version}`;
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
        const response = await readFetch(`/api/pilot/physical/history${scopeQuery({ businessId: tenantId, venueId })}&bottleId=${encodeURIComponent(bottleId)}`, { cache: "no-store", signal: controller.signal });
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
  const entryRef = refsFor(history?.events.map(event => event.eventId) ?? []);
  const behind = !!history && !!card && movedOn(history, card);
  const heading = useRef<HTMLHeadingElement>(null), opener = useRef<string | null>(null), focusReview = useRef(false);
  useEffect(() => { if (focusReview.current && heading.current) { focusReview.current = false; heading.current.focus(); } });
  function dismiss() {
    setReview(null);
    if (opener.current) document.getElementById(`undo-${opener.current}`)?.focus();
  }
  const refresh = () => { setShown(20); setVersion(value => value + 1); };
  async function submit() {
    if (readOnly || !onUndo || !history || !chosen || !activeReview?.confirmed || locked || behind) return;
    const request = createHistoryUndoRequest(history, chosen.eventId, crypto.randomUUID(), true, actorUserId, scope, bottleId);
    // Whatever the answer, the next undo is checked and confirmed afresh.
    setReview(null);
    await onUndo(request);
    setVersion(value => value + 1);
  }
  return <section aria-label="Bottle history entries" className="space-y-sm">
    <p className="text-control">Bottle <span className="font-mono">{shortRef(bottleId)}</span></p>
    <PressButton onClick={refresh} busy={!state}>Refresh history</PressButton>
    {!state ? <p role="status" className="text-control">Loading this bottle’s history…</p> : null}
    {state?.kind === "denied" ? <p role="status" className="text-control text-risk-ink">You no longer have access to this history, so it is hidden.</p> : null}
    {state?.kind === "unavailable" ? <p role="status" className="text-control text-risk-ink">This bottle’s history couldn’t load. Refresh to try again.</p> : null}
    {history ? <>
      <p className="text-control text-ink-soft">Now: {bottleStatusWord(history.bottle.status)} · {history.bottle.remainingMl} of {history.bottle.capturedCapacityMl} ml left{history.retired ? " · no longer in stock" : ""}.</p>
      {readOnly ? <p className="text-control text-ink-soft">Looking at history doesn’t change the bottle you chose or any unsent entry.</p> : null}
      <p className="break-words text-control text-grey">Loaded <time dateTime={history.observation.completedAt}>{timeInSentence(history.observation.completedAt)}</time>. {readOnly ? "Refresh to see later changes." : "Each undo is checked again when you send it; a change made since can stop it."}</p>
      {behind ? <p role="status" className="text-control text-risk-ink">This bottle changed after the stock on this page was loaded. Refresh stock above, then look here again before undoing anything.</p> : null}
      {!history.events.length ? <p className="text-control">Nothing recorded for this bottle yet.</p> : <ol ref={eventsList} aria-label="Bottle history, newest first" className="grid gap-sm">
        {[...history.events].reverse().slice(0, shown).map(event => {
          const eligible = historyUndoEligibility(history, event);
          const reversal = history.events.find(row => row.reversesEventId === event.eventId);
          const undone = event.reversesEventId ? history.events.find(row => row.eventId === event.reversesEventId) : undefined;
          return <li key={event.eventId} className="min-w-0 rounded-card border border-rule p-sm">
            <p className="text-control font-medium">{eventWord(event)} · {event.before.remainingMl} → {event.after.remainingMl} ml</p>
            <p className="break-words text-control text-grey"><time dateTime={event.occurredAt}>{readableTime(event.occurredAt)}</time>{event.before.status !== event.after.status ? ` · ${bottleStatusWord(event.before.status)} → ${bottleStatusWord(event.after.status)}` : ""}</p>
            {event.reversesEventId ? <p className="text-control text-ink-soft">{undone ? `This undid the ${undoWord(undone, undone.before.remainingMl - undone.after.remainingMl)} from ${timeInSentence(undone.occurredAt)}, entry ${entryRef(undone.eventId)}.` : "This undid an earlier entry."}</p> : null}
            {reversal ? <p className="text-control text-ink-soft">Undone later. This entry stays in the history.</p> : null}
            <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm focus-ring">Reference for support</summary>
              <p className="break-all font-mono">Entry {entryRef(event.eventId)} · recorded <time dateTime={event.recordedAt}>{timeInSentence(event.recordedAt)}</time></p>
            </details>
            {!readOnly && eligible.eligible && refusedUndos[event.operationKey] ? <p className="text-control text-ink-soft">{refusedUndos[event.operationKey]}</p>
              : !readOnly && eligible.eligible ? <PressButton id={`undo-${event.eventId}`} disabled={locked || behind} aria-label={`Undo ${undoWord(event, eligible.restoreMl)} from ${timeInSentence(event.occurredAt)}, entry ${entryRef(event.eventId)}`} onClick={() => { opener.current = event.eventId; focusReview.current = true; setReview({ binding, eventId: event.eventId, confirmed: false }); }}>Undo {undoWord(event, eligible.restoreMl)}</PressButton>
              : !readOnly && !eligible.eligible && ["pour", "waste", "write_off"].includes(event.kind) ? <p className="text-control text-ink-soft">{reasonWords(eligible.reason)}</p> : null}
          </li>;
        })}
      </ol>}
      {shown < history.events.length ? <PressButton onClick={event => {
        if (event.detail === 0 && document.activeElement === event.currentTarget) revealFocus.current = { identity: requestIdentity, offset: shown };
        setShown(value => value + 20);
      }}>Show earlier entries ({history.events.length - shown} more)</PressButton> : null}
      {!readOnly && chosen && eligibility?.eligible && activeReview && !behind && !refusedUndos[chosen.operationKey] ? <section aria-label="Check the undo" className="rounded-card border border-rule p-md">
        <h4 ref={heading} tabIndex={-1} className="rounded-sm font-serif text-subheading focus-ring">Undo the {undoWord(chosen, eligibility.restoreMl)}</h4>
        <p className="break-words text-control">Entry <span className="font-mono">{entryRef(chosen.eventId)}</span>, <time dateTime={chosen.occurredAt}>{exactTime(chosen.occurredAt)}</time>: {chosen.before.remainingMl} → {chosen.after.remainingMl} ml.</p>
        {chosen.kind === "pour" && !soldWhole(chosen) ? <p className="text-control text-ink-soft">This history doesn’t show whether a pour was on the house. If it was, undoing it takes it out of the losses too.</p> : null}
        <p className="text-control">Puts {eligibility.restoreMl} ml back in this bottle{eligibility.restoreStatus ? ` and lists it as ${eligibility.restoreStatus} again` : ""}. The original entry stays in the history and the undo is recorded as a new one.</p>
        <label className="mt-sm flex min-h-11 items-center gap-sm text-control"><input type="checkbox" disabled={locked} checked={activeReview.confirmed}
          onChange={event => setReview({ ...activeReview, confirmed: event.target.checked })} />This same bottle is in front of me.</label>
        <div className="mt-sm flex flex-wrap gap-sm"><PressButton tone="primary" disabled={locked || !activeReview.confirmed} onClick={() => void submit()}>Put {eligibility.restoreMl} ml back</PressButton>
          <PressButton onClick={dismiss}>Don’t undo</PressButton></div>
      </section> : null}
      {locked ? <p role="status" className="text-control text-ink-soft">{lockedReason}</p> : null}
    </> : null}
  </section>;
}

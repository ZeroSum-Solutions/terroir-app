"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { bottleHistorySchema, createHistoryUndoRequest, endedWholeBottle, historyUndoEligibility, type BottleHistory as History, type BottleHistoryEvent } from "@/domains/custody/bottle-history";
import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { readFetch } from "@/lib/pilot/read-fetch";
import { scopeQuery } from "./physical-client-api";
import { bottleStatusWord, readableTime, refsFor, shortRef, timeInSentence } from "./service-words";

type Read = { identity: { key: string }; kind: "loaded"; history: History } | { identity: { key: string }; kind: "unavailable" | "denied" };
type Props = { actorUserId: string; scope: CustodyScope; bottleId: string } & (
  { readOnly: true; stateVersion?: never; locked?: never; onUndo?: never; canUndoWholeBottle?: never }
  | { readOnly?: false; stateVersion: number; locked: boolean; onUndo: (request: PhysicalRequest) => Promise<void>;
    /** Off until Service accepts the undo of a write-off or a whole-bottle sale. */ canUndoWholeBottle?: boolean }
);
/** Told of the bottle in every history that loads, read-only ones too: it can be newer than the stock on screen. Keep the function stable. */
export const HistorySeenContext = createContext<((bottle: History["bottle"]) => void) | null>(null);
const EVENT_WORD: Record<BottleHistoryEvent["kind"], string> = { open: "Opened", pour: "Pour", waste: "Waste", close: "Closed", undo: "Undo", count: "Count", move: "Moved", write_off: "Written off" };
const REASONS: Record<string, string> = {
  "Service permission is not assigned.": "You can’t undo here: your account doesn’t include Service.",
  "Only the same open, active bottle can receive an undo.": "Can’t undo: this bottle is no longer open.",
  "This event is not in the current history.": "Can’t undo: refresh the history first.",
  "This event already has a reversal.": "Already undone.",
  "A later count set this bottle's level.": "Can’t undo: this bottle was counted after this entry. If the amount left is wrong, the bottle needs a new count.",
  "The full original amount cannot be restored to this bottle.": "Can’t undo: the bottle doesn’t have room for the full amount.",
  "The bottle changed after this entry.": "Can’t undo: something was recorded for this bottle after this entry.",
};
const NOT_HERE_YET = "This entry can’t be undone here yet.";
const reasonWords = (reason: string) => REASONS[reason] ?? "This entry can’t be undone.";

export function BottleHistory({ actorUserId, scope, bottleId, stateVersion, locked, onUndo, canUndoWholeBottle = false, readOnly = false }: Props) {
  const { actorId, tenantId, venueId } = scope, onSeen = useContext(HistorySeenContext);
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
  useEffect(() => { if (history) onSeen?.(history.bottle); }, [history, onSeen]);
  const binding = history ? `${key}:${JSON.stringify(history)}` : "";
  const activeReview = review?.binding === binding ? review : null;
  const chosen = history?.events.find(event => event.eventId === activeReview?.eventId);
  const eligibility = chosen && history ? historyUndoEligibility(history, chosen) : null;
  const entryRef = refsFor(history?.events.map(event => event.eventId) ?? []);
  const refresh = () => { setShown(20); setVersion(value => value + 1); };
  async function submit() {
    if (readOnly || !onUndo || !history || !chosen || !activeReview?.confirmed || locked) return;
    if (endedWholeBottle(chosen) && !canUndoWholeBottle) return;
    const request = createHistoryUndoRequest(history, chosen.eventId, crypto.randomUUID(), true, actorUserId, scope, bottleId);
    await onUndo(request);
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
      {!history.events.length ? <p className="text-control">Nothing recorded for this bottle yet.</p> : <ol ref={eventsList} aria-label="Bottle history, newest first" className="grid gap-sm">
        {[...history.events].reverse().slice(0, shown).map(event => {
          const eligible = historyUndoEligibility(history, event);
          const wholeBottleHeld = eligible.eligible && !canUndoWholeBottle && endedWholeBottle(event);
          const reversal = history.events.find(row => row.reversesEventId === event.eventId);
          return <li key={event.eventId} className="min-w-0 rounded-card border border-rule p-sm">
            <p className="text-control font-medium">{EVENT_WORD[event.kind]} · {event.before.remainingMl} → {event.after.remainingMl} ml</p>
            <p className="break-words text-control text-grey"><time dateTime={event.occurredAt}>{readableTime(event.occurredAt)}</time>{event.before.status !== event.after.status ? ` · ${bottleStatusWord(event.before.status)} → ${bottleStatusWord(event.after.status)}` : ""}</p>
            {event.reversesEventId ? <p className="text-control text-ink-soft">This undid an earlier entry.</p> : null}
            {reversal ? <p className="text-control text-ink-soft">Undone later. This entry stays in the history.</p> : null}
            <details className="text-control"><summary className="min-h-11 cursor-pointer py-sm focus-ring">Reference for support</summary>
              <p className="break-all font-mono">Entry {entryRef(event.eventId)} · recorded <time dateTime={event.recordedAt}>{timeInSentence(event.recordedAt)}</time></p>
            </details>
            {!readOnly && eligible.eligible && !wholeBottleHeld ? <PressButton disabled={locked} aria-label={`Undo ${eligible.restoreMl} ml ${EVENT_WORD[event.kind].toLowerCase()} from ${timeInSentence(event.occurredAt)}, entry ${entryRef(event.eventId)}`} onClick={() => setReview({ binding, eventId: event.eventId, confirmed: false })}>Undo {eligible.restoreMl} ml {EVENT_WORD[event.kind].toLowerCase()}</PressButton>
              : !readOnly && ["pour", "waste", "write_off"].includes(event.kind) ? <p className="text-control text-ink-soft">{eligible.eligible ? NOT_HERE_YET : reasonWords(eligible.reason)}</p> : null}
          </li>;
        })}
      </ol>}
      {shown < history.events.length ? <PressButton onClick={event => {
        if (event.detail === 0 && document.activeElement === event.currentTarget) revealFocus.current = { identity: requestIdentity, offset: shown };
        setShown(value => value + 20);
      }}>Show earlier entries ({history.events.length - shown} more)</PressButton> : null}
      {!readOnly && chosen && eligibility?.eligible && activeReview ? <section aria-label="Check the undo" className="rounded-card border border-rule p-md">
        <h4 className="font-serif text-subheading">Undo this {EVENT_WORD[chosen.kind].toLowerCase()}</h4>
        <p className="text-control">Puts {eligibility.restoreMl} ml back in this bottle ({timeInSentence(chosen.occurredAt)}). The original entry stays in the history and the undo is recorded as a new one.</p>
        <label className="mt-sm flex min-h-11 items-center gap-sm text-control"><input type="checkbox" disabled={locked} checked={activeReview.confirmed}
          onChange={event => setReview({ ...activeReview, confirmed: event.target.checked })} />This same bottle is in front of me.</label>
        <PressButton className="mt-sm" tone="primary" disabled={locked || !activeReview.confirmed} onClick={() => void submit()}>Put {eligibility.restoreMl} ml back</PressButton>
      </section> : null}
      {locked ? <p role="status" className="text-control text-ink-soft">Finish or clear the entry above before undoing an earlier one.</p> : null}
    </> : null}
  </section>;
}

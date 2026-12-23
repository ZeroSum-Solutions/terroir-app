"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { LocatedBottle } from "@/domains/custody/stock-read";
import { WRITE_OFF_REASONS, type WriteOffReason } from "@/domains/custody/write-off";
import { BottleActionPanel } from "./bottle-action-panel";
import { WRITE_OFF_WORD } from "./losses/reason-words";
import { INPUT } from "./service-bottle-card";
import { disposalMissing, disposalOutdated, type DisposalChoice, type DisposalKind, type goneCommand } from "./service-disposal";
import { vintageWord } from "./service-words";

/** A count changes how many bottles there are. It doesn't take back what was recorded. */
const countCorrects = (kind: DisposalKind) => `a stock count can correct how many bottles are on hand. The ${kind === "write_off" ? "loss" : "sale"} stays in the history.`;
type Gone = NonNullable<ReturnType<typeof goneCommand>>;

/** The chosen bottle's action area. The confirm step, or what was sent, takes the place of the entry form (`children`). */
export function DisposalArea({ row, refText, choice, awaiting, recorded, stockBehind, busy, locked, refusal, leftover, clearDisabled, onChange, onSend, onCancel, onDone, children }: {
  row: LocatedBottle; refText: string; choice: DisposalChoice | null; /** Sent for this bottle, no answer yet. */ awaiting: Gone | null; /** Confirmed for this bottle. */ recorded: Gone | null;
  stockBehind: boolean; busy: boolean; locked: boolean; refusal: string; /** An unsent entry the write-off or sale overtook. */ leftover: boolean; clearDisabled: boolean;
  onChange: (patch: Partial<Pick<DisposalChoice, "reason" | "note">>) => void; onSend: () => void; onCancel: () => void; onDone: () => void; children: ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null), opened = useRef<DisposalKind | null>(null);
  const sent = !!awaiting || !!recorded, kind = sent ? null : choice?.kind ?? null;
  // The tapped button is replaced by the confirm step, and comes back on Cancel. Once sent, the "Last entry" card takes the focus.
  useEffect(() => {
    const before = opened.current; opened.current = kind;
    if (kind && before !== kind) area.current?.querySelector<HTMLElement>("h5")?.focus();
    else if (!kind && before && !sent) (area.current?.querySelector<HTMLElement>(`[data-disposal="${before}"]:not([disabled])`) ?? area.current)?.focus();
  }, [kind, sent]);
  return <div ref={area} tabIndex={-1} className="rounded-card focus-ring">
    {awaiting ? <BottleActionPanel label="Bottle actions" bottleId={row.bottle.bottleId}>
      <p className="text-control">{busy ? "Sending…" : `${awaiting.kind === "write_off" ? "This write-off" : "This sale"} was sent, but not confirmed yet. It may already be recorded, so don’t enter it again: use “Check and send again” above.`}</p>
    </BottleActionPanel>
      : choice && !recorded ? <DisposalConfirm row={row} refText={refText} choice={choice} locked={locked} refusal={refusal} onChange={onChange} onSend={onSend} onCancel={onCancel} />
        : recorded ? <BottleActionPanel label="Bottle actions" bottleId={row.bottle.bottleId}>
          <p className="text-control">{recorded.kind === "write_off" ? `This bottle is written off: ${WRITE_OFF_WORD[recorded.reason].toLowerCase()}.` : "This bottle is recorded as sold whole."}{stockBehind ? " Refresh stock to see it leave the sealed bottles." : ""} If that’s wrong, {countCorrects(recorded.kind)}</p>
          {leftover ? <PressButton className="mt-md min-h-12" disabled={clearDisabled} onClick={onDone}>Done</PressButton> : null}
        </BottleActionPanel> : children}
  </div>;
}

function DisposalConfirm({ row, refText, choice, locked, refusal, onChange, onSend, onCancel }: {
  row: LocatedBottle; refText: string; choice: DisposalChoice; locked: boolean; refusal: string;
  onChange: (patch: Partial<Pick<DisposalChoice, "reason" | "note">>) => void; onSend: () => void; onCancel: () => void;
}) {
  const titleId = useId(), hintId = useId();
  const { identity, locationLabel, bottle } = choice.row, writeOff = choice.kind === "write_off";
  const outdated = disposalOutdated(choice, row), missing = outdated ? "" : disposalMissing(choice), needsWords = choice.reason === "other";
  const facts = [["Wine", identity.wineName], ["Vintage", vintageWord(identity)], ["Place", locationLabel], ["Bottle", refText]];
  return <BottleActionPanel label="Bottle actions" bottleId={bottle.bottleId}>
    <form aria-labelledby={titleId} className="space-y-md" onSubmit={event => { event.preventDefault(); onSend(); }}>
      <h5 id={titleId} tabIndex={-1} className="rounded-sm font-serif text-subheading focus-ring">{writeOff ? "Write off this sealed bottle?" : "Record this sealed bottle as sold whole?"}</h5>
      <dl className="grid grid-cols-[auto_1fr] gap-x-md gap-y-xs text-control">{facts.map(([term, value]) => <div key={term} className="contents">
        <dt className="text-ink-soft">{term}</dt><dd className="min-w-0 break-words font-medium">{value}</dd></div>)}</dl>
      {writeOff ? <>
        <label className="block text-control">Reason<SelectField className={`${INPUT} mt-xs`} required disabled={locked || outdated} value={choice.reason} onChange={event => onChange({ reason: event.target.value as WriteOffReason | "" })}>
          <option value="">Choose a reason</option>{WRITE_OFF_REASONS.map(reason => <option key={reason} value={reason}>{WRITE_OFF_WORD[reason]}</option>)}</SelectField></label>
        <label className="block text-control">{needsWords ? "What happened?" : "Note (optional)"}<input type="text" autoComplete="off" maxLength={500} required={needsWords} className={`${INPUT} mt-xs`} disabled={locked || outdated} value={choice.note} onChange={event => onChange({ note: event.target.value })} /></label>
      </> : null}
      <p className="text-control">This takes one sealed bottle out of stock. It can’t be undone here. If it turns out to be wrong, {countCorrects(choice.kind)}</p>
      {outdated ? <p role="status" className="text-control text-risk-ink">This bottle changed since you chose this, so it can’t be recorded as it is. Cancel, then check the bottle’s history.</p> : null}
      {refusal && !outdated ? <p className="text-control text-risk-ink">{refusal}</p> : null}
      {missing ? <p id={hintId} className="text-control text-ink-soft">{missing}</p> : null}
      <div className="flex flex-wrap gap-sm">
        <PressButton type="submit" tone="primary" className="min-h-12" aria-describedby={missing ? hintId : undefined} disabled={locked || outdated || !!missing}>{writeOff ? "Write off this bottle" : "Record as sold whole"}</PressButton>
        <PressButton className="min-h-12" onClick={onCancel}>Cancel</PressButton>
      </div>
    </form>
  </BottleActionPanel>;
}

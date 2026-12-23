"use client";

import type { ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { BottleForm } from "@/domains/custody/service-form";
import type { LocatedBottle } from "@/domains/custody/stock-read";
import { BottleActionPanel } from "./bottle-action-panel";
import { BottleGauge } from "./bottle-gauge";
import { DisposalButtons } from "./disposal-buttons";
import type { DisposalKind } from "./service-disposal";
import { bottleStatusWord, vintageWord } from "./service-words";
import styles from "./pilot-flow.module.css";

export const INPUT = "min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
export type ServiceAction = BottleForm["action"];

/** What the server accepts for a bottle in this state. Close needs an empty bottle. */
export function actionsFor(row: LocatedBottle, undoable: boolean): Exclude<ServiceAction, "">[] {
  if (row.bottle.status === "sealed") return ["open"];
  if (row.bottle.status !== "open") return [];
  return [row.bottle.remainingMl > 0 ? "pour" : null, row.bottle.remainingMl > 0 ? "waste" : null, row.bottle.remainingMl === 0 ? "close" : null, undoable ? "undo" : null]
    .filter((value): value is "pour" | "waste" | "close" | "undo" => value !== null);
}
const ACTION_NAME: Record<Exclude<ServiceAction, "">, string> = { open: "Open bottle", pour: "Pour", waste: "Waste", close: "Close empty bottle", undo: "Undo last" };
const SUBMIT_NAME: Record<Exclude<ServiceAction, "">, string> = { open: "Open this bottle", pour: "Record pour", waste: "Record waste", close: "Close bottle", undo: "Undo last pour or waste" };

/** One bottle with its quick actions. The chosen bottle shows its entry form below. */
export function ServiceBottleCard({ row, refText, selected, canAct, quickDisabled, undoable, onPick, onDispose, children }: {
  row: LocatedBottle; refText: string; selected: boolean; canAct: boolean; quickDisabled: boolean; undoable: boolean;
  onPick: (action?: Exclude<ServiceAction, "">) => void; /** Starts recording that a sealed bottle is gone. */ onDispose: (kind: DisposalKind) => void; children?: ReactNode;
}) {
  const { bottle, identity } = row;
  const name = `${identity.wineName}, ${row.locationLabel}, bottle ${refText}`;
  const actions = canAct ? actionsFor(row, undoable).filter(action => action !== "undo") : [];
  return <li data-bottle-id={bottle.bottleId} className={`${styles.card} ${selected ? `${styles.selected} ${styles.selectedCard}` : ""}`}>
    <p className={styles.location}>{row.locationLabel}</p>
    <h4 className={`mt-sm ${styles.wineTitle}`}>{identity.wineName}</h4>
    <p className="mt-xs text-control text-ink-soft">{identity.producerName} · {vintageWord(identity)} · {identity.volumeMl} ml</p>
    <div className={styles.bottleRead}>
      <div><p className={styles.remaining}>{bottle.remainingMl} <small>ml left</small></p>
        <p className="mt-xs text-control text-ink-soft">{bottleStatusWord(bottle.status)} · bottle <span className={styles.mono}>{refText}</span></p></div>
      <BottleGauge remainingMl={bottle.remainingMl} capacityMl={bottle.capturedCapacityMl} /></div>
    {canAct && !selected ? <div role="group" aria-label={`Actions for ${name}`} className="flex flex-wrap gap-sm">
      {actions.map(action => <PressButton key={action} tone={action === "pour" || action === "open" ? "primary" : "secondary"} data-bottle-action={action}
        aria-label={`${ACTION_NAME[action]}: ${name}`} disabled={quickDisabled} onClick={() => onPick(action)}>{ACTION_NAME[action]}</PressButton>)}
      {bottle.status === "sealed" ? <DisposalButtons name={name} disabled={quickDisabled} onChoose={onDispose} /> : null}
      <PressButton data-bottle-action="history" aria-label={`History: ${name}`} disabled={quickDisabled} onClick={() => onPick()}>History</PressButton>
    </div> : null}
    {selected ? <><p className="mt-sm text-control font-medium">Chosen bottle</p>{children}</> : null}
  </li>;
}

/** Stock moved on since this entry was started, so the server would refuse it. */
export function entryOutdated(row: LocatedBottle, draft: BottleForm | undefined): boolean {
  return !!draft && (draft.bottle.stateVersion !== row.bottle.stateVersion || draft.bottle.remainingMl !== row.bottle.remainingMl);
}

/** The entry form for the chosen bottle: what happened, how much, then one button that records it.
    A `recorded` entry is finished: choosing what happened next starts a new one. */
export function ServiceActionForm({ row, refusal, draft, recorded, awaiting, stockBehind, locked, busy, undoable, clearDisabled, onChange, onSubmit, onClear, onDispose }: {
  row: LocatedBottle; /** Why this entry wasn't sent. The page's own status announces it, so here it is plain text. */ refusal: string; draft: BottleForm | undefined; recorded: boolean; awaiting: boolean; stockBehind: boolean; locked: boolean; busy: boolean; undoable: boolean; clearDisabled: boolean;
  onChange: (patch: Partial<BottleForm>) => void; onSubmit: () => void; onClear: () => void; onDispose: (kind: DisposalKind) => void;
}) {
  const action = recorded ? "" : draft?.action ?? "";
  const outdated = !recorded && !awaiting && entryOutdated(row, draft);
  /** A saved “Undo last” whose pour is no longer the last entry has nothing to undo. */
  const undoGone = action === "undo" && !undoable && !awaiting && !outdated;
  const choices = actionsFor(row, undoable);
  return <BottleActionPanel label="Bottle actions" bottleId={row.bottle.bottleId}>
    <form className="space-y-md" onSubmit={event => { event.preventDefault(); onSubmit(); }}>
      {choices.length && !action && !recorded && !stockBehind ? <p className="text-control">Choose what happened.</p> : null}
      {choices.length ? <div role="group" aria-label="What happened" className="flex flex-wrap gap-sm">
        {choices.map(choice => <PressButton key={choice} tone={choice === "open" && !action ? "primary" : "secondary"} aria-pressed={action === choice} className={action === choice ? styles.selectedButton : ""}
          disabled={locked} onClick={() => onChange({ action: choice })}>{ACTION_NAME[choice]}</PressButton>)}
        {row.bottle.status === "sealed" ? <DisposalButtons disabled={locked} onChoose={onDispose} /> : null}
      </div> : null}
      {action === "open" ? <label className="block text-control">Kept fresh with<SelectField className={`${INPUT} mt-xs`} disabled={locked} value={draft?.preservationMethod ?? "none"} onChange={event => onChange({ preservationMethod: event.target.value as BottleForm["preservationMethod"] })}>
        <option value="none">Nothing</option><option value="coravin">Coravin</option><option value="argon">Argon</option><option value="vacuum">Vacuum stopper</option></SelectField></label> : null}
      {action === "pour" || action === "waste" ? <label className="block text-control">{action === "pour" ? "Amount poured (ml)" : "Amount wasted (ml)"}
        <input type="text" inputMode="numeric" autoComplete="off" maxLength={10} className={`${INPUT} mt-xs`} disabled={locked} value={draft?.amount ?? ""} onChange={event => onChange({ amount: event.target.value })} />
        <span className="mt-xs block text-ink-soft">{row.bottle.remainingMl} ml left in this bottle.</span></label> : null}
      {action === "waste" ? <label className="block text-control">Why was it wasted?<input className={`${INPUT} mt-xs`} maxLength={500} disabled={locked} value={draft?.reason ?? ""} onChange={event => onChange({ reason: event.target.value })} /></label> : null}
      {action === "close" ? <p className="text-control">This bottle is empty. Closing it takes it off the open list.</p> : null}
      {action === "undo" ? <label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" checked={draft?.sameBottlePresent ?? false} disabled={locked} onChange={event => onChange({ sameBottlePresent: event.target.checked })} />This same bottle is in front of me</label> : null}
      {recorded || stockBehind ? <p className="text-control">Your last entry for this bottle is recorded.{stockBehind ? " Refresh stock to see the new level before recording more." : choices.length ? " Choose what happened next, or press Done." : ""}</p> : null}
      {awaiting && !busy ? <p className="text-control">Sent, but not confirmed yet. It may already be recorded, so don’t enter it again: use “Check and send again” above.</p> : null}
      {outdated && draft ? <p className="text-control text-risk-ink">This bottle changed since you started this entry (it had {draft.bottle.remainingMl} ml, now {row.bottle.remainingMl} ml), so it can’t be recorded as it is. Check this bottle’s history, then cancel and enter it again only if it’s missing.</p> : null}
      {undoGone ? <p className="text-control text-risk-ink">Another entry was recorded since, so “Undo last” no longer applies. Cancel, then undo it from this bottle’s history.</p> : null}
      {refusal && !outdated && !undoGone && !stockBehind ? <p className="text-control text-risk-ink">{refusal}</p> : null}
      <div className="flex flex-wrap gap-sm">
        {action ? <PressButton type="submit" tone="primary" busy={busy} disabled={locked || outdated || undoGone}>{SUBMIT_NAME[action]}</PressButton> : null}
        <PressButton disabled={clearDisabled} onClick={onClear}>{recorded ? "Done" : "Cancel"}</PressButton>
      </div>
    </form>
  </BottleActionPanel>;
}

"use client";
import { useId, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { PilotScopeView } from "../receiving-api";
import { saveDraft, type useAnswerGuard } from "../../setup/setup-api";
import { AddWine, typedFields, type EntryMark, type UseAdded } from "./add-wine";
import { useAdding } from "./adding";
import { AskOwner } from "./ask-owner";
import type { MissingWineFacts } from "./details";
import type { Ownership } from "./use-ownership";

type Props = {
  scope: PilotScopeView; ownership: Ownership; facts: MissingWineFacts; locked: boolean;
  /** Keeps this wine's typing and request key apart from another row's. */
  slot: string;
  /** The row this wine is for, or the words of a search for no row. Another form for the same one waits for its add. */
  place: string; mark: EntryMark; onAdded: UseAdded;
  /** The screen's own guard: it outlives this step, so an answer that comes after the step is gone can still be told. */
  guard: ReturnType<typeof useAnswerGuard>;
  /** Says what became of a wine whose row or search changed before the answer came. */
  onLeft: (message: string) => void;
  /** This step also goes away while the page checks who is signed in. */
  rechecks?: boolean;
  /** Asks again for wines, for someone who waited for an owner. */
  onLookAgain?: () => void;
};

/** What to do about a wine that is not on the wine list: an owner adds it here, anyone else gets the words to ask one. */
export function MissingWine(props: Props) {
  const { scope, ownership, facts, locked } = props, account = scope.actorUserId;
  if (!account) return null;
  if (ownership.state === "checking") return <p className="text-body-sm text-ink-soft">Checking who can add this wine…</p>;
  if (ownership.state === "unavailable") return <div className="space-y-xs">
    <p className="break-words text-body-sm text-ink-soft">We can’t tell yet whether you can add this wine. {ownership.message}</p>
    <PressButton disabled={locked} onClick={ownership.retry}>Check again</PressButton>
  </div>;
  return ownership.state === "owner" ? <OwnerStep {...props} account={account} /> : <AskOwner facts={facts} venueName={scope.venueName} locked={locked} onLookAgain={props.onLookAgain} />;
}

function OwnerStep({ scope, account, slot, facts, locked, place, mark, onAdded, guard, onLeft, rechecks }: Props & { account: string }) {
  const [open, setOpen] = useState(() => typedFields(account, slot, facts.words) !== null), panel = useId();
  const wanted = `${account}:${scope.venueId}:${place}`, busy = useAdding(wanted), row = facts.row?.sourceRow;
  function toggle() {
    // Closing gives the typing up. A request that got no answer keeps its key, so the same wine typed again is the same request.
    if (open) saveDraft(account, slot, null);
    setOpen(!open);
  }
  return <div className="space-y-sm" data-missing-wine="owner">
    <PressButton aria-expanded={open} aria-controls={panel} aria-label={row ? `${open ? "Close adding" : "Add this wine"} for row ${row}` : undefined} disabled={locked || busy} onClick={toggle}>{open ? "Close adding" : busy ? "Adding…" : "Add this wine"}</PressButton>
    {open ? <div id={panel} className="rounded-card border border-rule bg-surface p-md"><AddWine scope={scope} account={account} slot={slot} facts={facts} locked={locked} busy={busy} place={wanted} guard={guard} mark={mark} onAdded={onAdded} onLeft={onLeft} rechecks={rechecks} /></div> : null}
  </div>;
}

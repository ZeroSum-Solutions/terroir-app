"use client";
import { useId, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { PilotScopeView } from "../receiving-api";
import { AddWine, typedFields, type UseAdded } from "./add-wine";
import { AskOwner } from "./ask-owner";
import type { MissingWineFacts } from "./details";
import type { Ownership } from "./use-ownership";

type Props = {
  scope: PilotScopeView; ownership: Ownership; facts: MissingWineFacts; locked: boolean;
  /** Keeps this wine's typing and request key apart from another row's. */
  slot: string; onAdded: UseAdded;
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

function OwnerStep({ scope, account, slot, facts, locked, onAdded }: Props & { account: string }) {
  const [open, setOpen] = useState(() => typedFields(account, slot, facts.words) !== null), panel = useId();
  const row = facts.row?.sourceRow;
  return <div className="space-y-sm" data-missing-wine="owner">
    <PressButton aria-expanded={open} aria-controls={panel} aria-label={row ? `${open ? "Close adding" : "Add this wine"} for row ${row}` : undefined} disabled={locked} onClick={() => setOpen(!open)}>{open ? "Close adding" : "Add this wine"}</PressButton>
    {open ? <div id={panel} className="rounded-card border border-rule bg-surface p-md"><AddWine scope={scope} account={account} slot={slot} facts={facts} locked={locked} onAdded={onAdded} /></div> : null}
  </div>;
}

"use client";
import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { AdviceCandidate, AdviceScope } from "@/domains/pilot/advice/contract";
import { adviceConflict, unreadableSaved, type AdviceConflict, type ConflictChoice } from "@/domains/pilot/advice/conflict";
import { emptyAssertion, type AdviceDraft } from "@/domains/pilot/advice/recovery";
import { SavedWorkChoice } from "./saved-work";

/** What a person has to decide about their own work at the place on screen, when checking it couldn't save it. */
export type HeldQuestion = { kind: "versions"; conflict: AdviceConflict }
  | { kind: "unsaved"; /** Null when this tab has typed nothing and only the saved copy is in the way. */ draft: AdviceDraft | null; /** The saved bytes, when they can't be read. */ unreadable: string | null };

export const emptyDraft = (scope: AdviceScope): AdviceDraft => ({ scope, query: "", task: "pairing", assertion: emptyAssertion(), journal: null });
export function heldQuestion(scope: AdviceScope, held: AdviceDraft | null): HeldQuestion {
  const conflict = held && adviceConflict(held);
  return conflict ? { kind: "versions", conflict } : { kind: "unsaved", draft: held, unreadable: unreadableSaved(scope) };
}

/** Asked only of the person whose work it is, at the place it was typed for. */
export function OwnHeldWork({ question, stock, busy, onChoose, onKeep, onDiscard, onDiscardSaved }: { question: HeldQuestion; stock: readonly AdviceCandidate[] | null; busy: boolean; onChoose: (choice: ConflictChoice) => void; onKeep: () => void; onDiscard: () => void; onDiscardSaved: () => void }) {
  const [sure, setSure] = useState(false);
  if (question.kind === "versions") return <SavedWorkChoice conflict={question.conflict} stock={stock} busy={busy} onChoose={onChoose}/>;
  const { draft, unreadable } = question;
  return <div className="mt-md border-t border-rule pt-md">
    <p>{unreadable === null ? "This tab’s copy isn’t saved in this browser." : `The copy saved in this browser can’t be read. ${draft ? "You can save this tab’s copy in its place" : "You can start fresh"}, and the unreadable one is kept in this browser too.`}</p>
    {draft && <p className="mt-xs">Discarding this tab’s copy can’t be undone.{draft.journal?.status === "uncertain" ? " It holds wine facts that were sent and got no clear answer. Check that wine’s recorded facts before you send them again." : ""}</p>}
    <div className="mt-sm flex flex-wrap gap-sm">
      <PressButton disabled={busy} onClick={onKeep}>{draft ? "Save this tab’s copy" : "Keep a copy and start fresh"}</PressButton>
      {draft && <PressButton disabled={busy} onClick={onDiscard}>Discard this tab’s copy</PressButton>}
      {unreadable !== null && !sure && <PressButton disabled={busy} onClick={() => setSure(true)}>Discard the unreadable copy</PressButton>}
    </div>
    {unreadable !== null && sure && <div className="mt-sm">
      <p>The unreadable copy may hold wine facts that were sent and never confirmed. Discarding it can’t be undone.</p>
      <div className="mt-sm flex flex-wrap gap-sm"><PressButton disabled={busy} onClick={onDiscardSaved}>Yes, discard the unreadable copy</PressButton><PressButton disabled={busy} onClick={() => setSure(false)}>Keep it</PressButton></div>
    </div>}
  </div>;
}

/** Work that isn't known to belong to the person and place on screen. It says nothing about what the work is. */
export function OtherHeldWork({ count, loaded, busy, onReturn, onDiscard }: { count: number; loaded: boolean; busy: boolean; /** Null when it isn't this person's. */ onReturn: (() => void) | null; onDiscard: () => void }) {
  return <div className="mt-sm">
    <p>This tab has unsaved work{loaded ? " from another account or place, so it isn’t shown here." : ". It isn’t shown until the account and place it was typed in are confirmed."} To keep it, leave this tab open. Discarding {count > 1 ? `removes all ${count} pieces and` : "it"} can’t be undone.</p>
    <div className="mt-sm flex flex-wrap gap-sm">
      {onReturn && <PressButton disabled={busy} onClick={onReturn}>Go back to where it was typed</PressButton>}
      <PressButton disabled={busy} onClick={onDiscard}>{count > 1 ? `Discard all ${count}` : "Discard it"}</PressButton>
    </div>
  </div>;
}

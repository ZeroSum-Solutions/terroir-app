"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { AdviceCandidate, AdviceScope } from "@/domains/pilot/advice/contract";
import { adviceConflict, unreadableSaved, type AdviceConflict, type ConflictChoice } from "@/domains/pilot/advice/conflict";
import { emptyAssertion, type AdviceDraft } from "@/domains/pilot/advice/recovery";
import { SavedWorkChoice } from "./saved-work";

/** What a person has to decide about their own work at the place on screen, when checking it couldn't save it. */
export type HeldQuestion = { kind: "versions"; conflict: AdviceConflict }
  | { kind: "unsaved"; draft: AdviceDraft; /** False when this tab has typed nothing and only the saved copy is in the way. */ typed: boolean; /** The saved bytes, when they can't be read. */ unreadable: string | null };

export function heldQuestion(scope: AdviceScope, held: AdviceDraft | null): HeldQuestion {
  const conflict = held && adviceConflict(held);
  if (conflict) return { kind: "versions", conflict };
  return { kind: "unsaved", draft: held ?? { scope, query: "", task: "pairing", assertion: emptyAssertion(), journal: null }, typed: held !== null, unreadable: unreadableSaved(scope) };
}

/** Asked only of the person whose work it is, at the place it was typed for. */
export function OwnHeldWork({ question, stock, busy, onChoose, onKeep, onDiscard }: { question: HeldQuestion; stock: readonly AdviceCandidate[] | null; busy: boolean; onChoose: (choice: ConflictChoice) => void; onKeep: () => void; onDiscard: () => void }) {
  if (question.kind === "versions") return <SavedWorkChoice conflict={question.conflict} stock={stock} busy={busy} onChoose={onChoose}/>;
  const { draft, typed, unreadable } = question;
  return <div className="mt-md border-t border-rule pt-md">
    <p>{unreadable === null ? "This tab’s copy isn’t saved in this browser." : `The copy saved in this browser can’t be read. ${typed ? "You can save this tab’s copy in its place." : "You can start fresh."} The unreadable one is kept in this browser too.`}</p>
    {typed && <p className="mt-xs">Discarding this tab’s copy can’t be undone.{draft.journal?.status === "uncertain" ? " It holds wine facts that were sent and got no clear answer. Check that wine’s recorded facts before you send them again." : ""}</p>}
    <div className="mt-sm flex flex-wrap gap-sm">
      {unreadable !== null && <PressButton disabled={busy} onClick={onKeep}>{typed ? "Save this tab’s copy" : "Keep a copy and start fresh"}</PressButton>}
      {typed && <PressButton disabled={busy} onClick={onDiscard}>Discard this tab’s copy</PressButton>}
    </div>
  </div>;
}

/** Work that isn't known to belong to the person and place on screen. It says nothing about what the work is. */
export function OtherHeldWork({ loaded, busy, onReturn, onDiscard }: { loaded: boolean; busy: boolean; /** Null when it isn't this person's. */ onReturn: (() => void) | null; onDiscard: () => void }) {
  return <div className="mt-sm">
    <p>{loaded ? "This tab has unsaved work from another account or place, so it isn’t shown here. To keep it, leave this tab open." : "This tab has unsaved work. It isn’t shown until wines in stock load for the account and place it was typed in. To keep it, leave this tab open."} Discarding it can’t be undone.</p>
    <div className="mt-sm flex flex-wrap gap-sm">
      {onReturn && <PressButton disabled={busy} onClick={onReturn}>Go back to where it was typed</PressButton>}
      <PressButton disabled={busy} onClick={onDiscard}>Discard it</PressButton>
    </div>
  </div>;
}

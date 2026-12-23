"use client";
import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { AdviceCandidate, AdviceScope } from "@/domains/pilot/advice/contract";
import { adviceConflict, unreadableSaved, type AdviceConflict, type ConflictChoice } from "@/domains/pilot/advice/conflict";
import { emptyAssertion, type AdviceDraft } from "@/domains/pilot/advice/recovery";
import { SavedWorkChoice } from "./saved-work";

/** What a person has to decide about their own work at the place on screen, when checking it couldn't save it. */
export type HeldQuestion = { kind: "versions"; conflict: AdviceConflict; /** The saved copy changed after this tab read it. */ moved: boolean }
  | { kind: "unsaved"; /** Null when this tab has typed nothing and only the saved copy is in the way. */ draft: AdviceDraft | null; /** The saved bytes, when they can't be read. */ unreadable: string | null };

export const emptyDraft = (scope: AdviceScope): AdviceDraft => ({ scope, query: "", task: "pairing", assertion: emptyAssertion(), journal: null });
export function heldQuestion(scope: AdviceScope, held: AdviceDraft | null, /** The saved bytes this tab last read, when it knows them. */ basisRaw?: string | null): HeldQuestion {
  const conflict = held && adviceConflict(held);
  return conflict ? { kind: "versions", conflict, moved: basisRaw !== undefined && basisRaw !== conflict.savedRaw } : { kind: "unsaved", draft: held, unreadable: unreadableSaved(scope) };
}

/** A second yes counts only for exactly what was on screen when the first was given. */
function useSecondYes(about: readonly unknown[]) {
  const [first, setFirst] = useState<readonly unknown[] | null>(null);
  const sure = first !== null && first.length === about.length && about.every((thing, i) => thing === first[i]);
  if (first && !sure) setFirst(null);
  return { sure, ask: () => setFirst(about), no: () => setFirst(null) };
}
function SecondYes({ words, yes, no, busy, onYes, onNo }: { words: string; yes: string; no: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  return <div className="mt-sm"><p>{words}</p><div className="mt-sm flex flex-wrap gap-sm"><PressButton disabled={busy} onClick={onYes}>{yes}</PressButton><PressButton disabled={busy} onClick={onNo}>{no}</PressButton></div></div>;
}

/** Asked only of the person whose work it is, at the place it was typed for. */
export function OwnHeldWork({ question, stock, busy, onChoose, onKeep, onDiscard, onDiscardSaved }: { question: HeldQuestion; stock: readonly AdviceCandidate[] | null; busy: boolean; onChoose: (choice: ConflictChoice) => void; onKeep: () => void; onDiscard: () => void; onDiscardSaved: () => void }) {
  const discarding = useSecondYes([question]);
  if (question.kind === "versions") return <SavedWorkChoice conflict={question.conflict} moved={question.moved} stock={stock} busy={busy} onChoose={onChoose}/>;
  const { draft, unreadable } = question;
  return <div className="mt-md border-t border-current/25 pt-md">
    <p>{unreadable === null ? "This tab’s copy isn’t saved in this browser." : `The copy saved in this browser can’t be read. ${draft ? "You can save this tab’s copy in its place" : "You can start fresh"}, and the unreadable one is kept in this browser too.`}</p>
    {draft && <p className="mt-xs">Discarding this tab’s copy can’t be undone.{draft.journal?.status === "uncertain" ? " It holds wine facts that were sent and got no clear answer. Check that wine’s recorded facts before you send them again." : ""}</p>}
    <div className="mt-sm flex flex-wrap gap-sm">
      <PressButton disabled={busy} onClick={onKeep}>{draft ? "Save this tab’s copy" : "Keep a copy and start fresh"}</PressButton>
      {draft && <PressButton disabled={busy} onClick={onDiscard}>Discard this tab’s copy</PressButton>}
      {unreadable !== null && !discarding.sure && <PressButton disabled={busy} onClick={discarding.ask}>Discard the unreadable copy</PressButton>}
    </div>
    {unreadable !== null && discarding.sure && <SecondYes words="The unreadable copy may hold wine facts that were sent and never confirmed. Discarding it can’t be undone." yes="Yes, discard the unreadable copy" no="Keep it" busy={busy} onYes={onDiscardSaved} onNo={discarding.no}/>}
  </div>;
}

/** Work that isn't known to belong to the person and place on screen. It says nothing about what the work is. */
export function OtherHeldWork({ held, confirmed, busy, onReturn, onDiscard }: { held: readonly AdviceDraft[]; /** The server has said who and where this is. */ confirmed: boolean; busy: boolean; /** Null when it isn't this person's. */ onReturn: (() => void) | null; onDiscard: () => void }) {
  const discarding = useSecondYes([confirmed, busy, ...held]), count = held.length;
  return <div className="mt-sm">
    <p>This tab has unsaved work{confirmed ? " from another account or place, so it isn’t shown here." : ". It isn’t shown until the account and place it was typed in are confirmed."} To keep it, leave this tab open. Discarding {count > 1 ? `removes all ${count} pieces and` : "it"} can’t be undone.</p>
    <div className="mt-sm flex flex-wrap gap-sm">
      {onReturn && <PressButton disabled={busy} onClick={onReturn}>Go back to where it was typed</PressButton>}
      {!discarding.sure && <PressButton disabled={busy} onClick={discarding.ask}>{count > 1 ? `Discard all ${count}` : "Discard it"}</PressButton>}
    </div>
    {discarding.sure && <SecondYes words={count > 1 ? `Discard all ${count} pieces of unsaved work?` : "Discard this unsaved work?"} yes={count > 1 ? `Yes, discard all ${count}` : "Yes, discard it"} no={count > 1 ? "Keep them" : "Keep it"} busy={busy} onYes={onDiscard} onNo={discarding.no}/>}
  </div>;
}

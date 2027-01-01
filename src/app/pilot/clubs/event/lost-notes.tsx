"use client";

import { PressButton } from "@/components/terroir-ui/press-button";

import { Stars } from "../../reviews/stars";
import { CARD, INPUT, useLeaveGuardWithWords } from "../../setup/setup-api";
import { isUnsaved, mayBeSaved, tidyNote, type NoteDraft } from "./note-drafts";

/** A note that can't be saved any more: the wine went off the list, or the person can't take part now. */
export function LostNotes({ drafts, canWrite, onDrop }: { drafts: Record<string, NoteDraft>; /** About this pour. */ canWrite: (pourId: string) => boolean; onDrop: (pourId: string) => void }) {
  const lost = Object.entries(drafts).filter(([pourId, draft]) => isUnsaved(draft) && (tidyNote(draft.words) !== "" || draft.halfStars !== null) && !canWrite(pourId));
  const held = useLeaveGuardWithWords(lost.length > 0, "Your note is still here. Copy it or remove it, then leave.");
  if (lost.length === 0) return null;
  return (
    <section tabIndex={-1} className={`${CARD} grid justify-items-start gap-md focus-ring`}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">What you wrote</h2>
      <p role="alert" className="text-control">{lost.length === 1 ? "You can’t write about this wine any more. Copy your note if you want to keep it." : "You can’t write about these wines any more. Copy your notes if you want to keep them."}</p>
      {lost.map(([pourId, draft], index) => (
        <div key={pourId} className="grid w-full justify-items-start gap-sm">
          {draft.halfStars === null ? null : <p><Stars halfStars={draft.halfStars} /></p>}
          {draft.words === "" ? null : <textarea readOnly rows={3} dir="auto" value={draft.words} aria-label={`Words you typed, ${index + 1} of ${lost.length}`} className={`${INPUT} py-sm`} onFocus={(event) => event.target.select()} />}
          {mayBeSaved(draft) ? <p className="text-control text-ink-soft">We don’t know if this was saved. If it was, it stands under “Your tasting notes” on the clubs page.</p> : null}
          <PressButton aria-label={`Remove it: ${index + 1} of ${lost.length}`} onClick={() => onDrop(pourId)}>Remove it</PressButton>
        </div>
      ))}
      {held}
    </section>
  );
}

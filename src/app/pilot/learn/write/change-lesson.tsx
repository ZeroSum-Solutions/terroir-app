"use client";

import { PressButton } from "@/components/terroir-ui/press-button";

import { CARD, readDraft } from "../../setup/setup-api";
import { draftSlot } from "./lesson-draft";
import { RemoveLesson, type RemovalStep } from "./write-parts";

/** Under a lesson, for a person who may change it. */
export function ChangeLesson({ lessonId, accountId, onChange, onRemoval }: { lessonId: string; accountId: string; onChange: () => void; onRemoval: (step: RemovalStep) => void }) {
  const kept = readDraft(accountId, draftSlot(lessonId)) !== null;
  return (
    <section className={CARD} aria-label="Change this lesson">
      <p className="text-control">You can change this lesson. Readers get the new version, and see what you changed.</p>
      <div className="mt-sm flex flex-wrap gap-sm">
        <PressButton onClick={onChange}>{kept ? "Go on with your changes" : "Change it"}</PressButton>
        <RemoveLesson lessonId={lessonId} accountId={accountId} onStep={onRemoval} />
      </div>
    </section>
  );
}

/** For someone who left words for a lesson in this tab and can't change it now. `gone`: they can't any more. */
export function WordsOnly({ gone, onSee }: { gone: boolean; onSee: () => void }) {
  return (
    <section className={CARD} aria-label="What you wrote">
      <p className="text-control">{gone ? "You can’t change this lesson any more. " : ""}What you wrote for it is still in this tab.</p>
      <PressButton className="mt-sm" onClick={onSee}>See what you wrote</PressButton>
    </section>
  );
}

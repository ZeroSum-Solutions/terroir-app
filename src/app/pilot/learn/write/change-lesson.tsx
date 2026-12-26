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

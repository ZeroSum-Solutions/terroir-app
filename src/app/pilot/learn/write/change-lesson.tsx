"use client";

import { CARD } from "../../setup/setup-api";
import { RemoveLesson, type RemovalStep } from "./write-parts";

/** Under a lesson, for a person who may take it away. */
export function ChangeLesson({ lessonId, accountId, onRemoval }: { lessonId: string; accountId: string; onRemoval: (step: RemovalStep) => void }) {
  return (
    <section className={CARD} aria-label="Remove this lesson">
      <p className="text-control">You can take this lesson away.</p>
      <div className="mt-sm flex flex-wrap gap-sm">
        <RemoveLesson lessonId={lessonId} accountId={accountId} onStep={onRemoval} />
      </div>
    </section>
  );
}

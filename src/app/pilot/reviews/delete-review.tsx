"use client";

import { useEffect, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { NamedWine } from "@/domains/pilot/wines/port";

import { useLeaveGuardWithWords } from "../setup/setup-api";
import { Problem } from "./review-parts";
import { aboutWords } from "./review-words";
import { useReviewCommand } from "./use-review-command";

/**
 * Asks before it deletes. Like the form, it stays with the vintage it was opened on, so that a refusal or a lost answer is always
 * seen, whatever the page shows by then.
 */
export function DeleteReview({ wine, reviewId, accountId, onDeleted, onKeep }: {
  wine: NamedWine; reviewId: string; accountId: string; onDeleted: () => void; /** `isUnsure`: a delete was sent, and nobody knows whether it was carried out. */ onKeep: (isUnsure: boolean) => void;
}) {
  const { send, busy, problem } = useReviewCommand(accountId);
  const held = useLeaveGuardWithWords(busy, "Your review is still being deleted. Wait for the answer.");
  const question = useRef<HTMLParagraphElement>(null);
  useEffect(() => { question.current?.focus(); }, []);

  async function remove() {
    const answer = await send({ kind: "delete", reviewId });
    if (answer && "done" in answer) onDeleted();
  }
  return (
    <div className="grid gap-sm rounded-md bg-surface-raised p-md text-control">
      <p ref={question} tabIndex={-1} className="focus-ring">Delete your review {aboutWords(wine)}? Your stars and words go for good, with every earlier version. If two pages of this wine were made one, an older review of yours from the other page goes too.</p>
      {problem ? <Problem problem={problem} /> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton tone="danger" busy={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete for good"}</PressButton>
        <PressButton disabled={busy} onClick={() => onKeep(problem !== null)}>Keep it</PressButton>
      </div>
    </div>
  );
}

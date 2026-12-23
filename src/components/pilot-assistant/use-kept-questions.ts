"use client";

import { useEffect, useRef, useState } from "react";

import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { dropKept, keepQuestions, keptQuestions, type Kept, type SentQuestion } from "./kept-questions";
import type { OpenQuestion } from "./open-questions";
import type { TurnAttempt } from "./turn-attempt";
import type { Drafts } from "./use-drafts";

/** What a sheet starts with after a check of who is here, and how it keeps that for the next one. */
export function useKeptQuestions(scopeKey: string) {
  const [kept] = useState(() => keptQuestions(scopeKey));
  const sentRef = useRef<SentQuestion | null>(null);
  const [checks, setChecks] = useState(0);
  // Runs only in a sheet that has them itself: it was opened again, or it stayed through the check.
  useEffect(dropKept, [checks]);
  return {
    kept,
    /** Notes the question on its way. Call what this returns once it has an end. */
    sending(attempt: TurnAttempt, sentAt: number) {
      const sent = sentRef.current = { attempt, sentAt };
      return () => { if (sentRef.current === sent) sentRef.current = null; };
    },
    /** What stays after this session event, or null when someone else may be here. */
    keep(event: Event, held: { open: readonly OpenQuestion[]; drafts: Drafts; conversationId: string | null }): Kept | null {
      if (!isPilotVisibilityCheck(event)) return null;
      setChecks((count) => count + 1);
      return keepQuestions(scopeKey, { ...held, sent: sentRef.current });
    },
  };
}

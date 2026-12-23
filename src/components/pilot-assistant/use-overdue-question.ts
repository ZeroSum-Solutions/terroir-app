"use client";

import { useEffect, useState } from "react";

import { STALE_PENDING_MS } from "@/domains/agents/conversation/conversation-state";
import type { AssistantThreadEntry } from "./assistant-thread-item";
import type { OpenQuestion } from "./open-questions";

/** The server starts its own wait a moment after the question left here. */
const OVERDUE_AFTER_MS = STALE_PENDING_MS + 5_000;

/**
 * The question on screen that has been unfinished for so long that the server
 * lets the same request run again, or null. Only a question this browser asked
 * can be sent again: the server checks the screen it was asked from too.
 */
export function useOverdueQuestion(open: readonly OpenQuestion[], conversationId: string | null, entries: readonly AssistantThreadEntry[]): OpenQuestion | null {
  const waiting = open.filter((item) => item.held && item.attempt.conversationId === conversationId
    && entries.some((entry) => entry.pending && entry.turn === item.attempt.turn)).sort((a, b) => a.sentAt - b.sentAt)[0];
  const dueAt = waiting ? waiting.sentAt + OVERDUE_AFTER_MS : null;
  const [passed, setPassed] = useState(0);
  useEffect(() => {
    if (dueAt === null) return;
    const timer = setTimeout(() => setPassed(dueAt), Math.max(0, dueAt - Date.now()));
    return () => clearTimeout(timer);
  }, [dueAt]);
  return waiting && dueAt !== null && passed >= dueAt ? waiting : null;
}

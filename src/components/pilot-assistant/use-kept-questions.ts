"use client";

import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { checkedAccountId, onAccountChecked } from "@/lib/pilot/page-account";
import { dropKept, isKept, keepQuestions, keptBehind, keptQuestions, type Kept, type SentQuestion } from "./kept-questions";
import type { OpenQuestion } from "./open-questions";
import type { TurnAttempt } from "./turn-attempt";
import type { Drafts } from "./use-drafts";

/**
 * Keeps what a sheet holds through a check of who is here, and gives it back
 * once that check has named the same account. The sheet can be open before that:
 * it then starts empty, and `onBack` gets what was kept as soon as the account
 * is known and nothing is running.
 */
export function useKeptQuestions(scopeKey: string, { idle, conversationId, onBack }: {
  idle: boolean; conversationId: string | null; onBack: (kept: Kept) => void;
}) {
  const accountId = useSyncExternalStore(onAccountChecked, checkedAccountId, () => null);
  /** The venue where something was left when this sheet last started empty. */
  const [leftIn, setLeftIn] = useState(() => (isKept(scopeKey) ? scopeKey : null));
  const sentRef = useRef<SentQuestion | null>(null);

  const giveBack = useEffectEvent(() => {
    if (accountId === null && isKept(scopeKey)) return;
    const kept = keptQuestions(scopeKey, accountId);
    // Also what belongs to another venue or account: this sheet is not where it comes back.
    dropKept();
    if (kept) onBack(conversationId === null ? kept : keptBehind(kept));
  });
  useEffect(() => {
    if (idle) giveBack();
  }, [accountId, idle, scopeKey]);

  return {
    /** Something was left here, and it isn't known yet whether the same person is back. */
    waiting: leftIn === scopeKey && accountId === null,
    /** Notes the question on its way. Call what this returns once it has an end. */
    sending(attempt: TurnAttempt, sentAt: number) {
      const sent = sentRef.current = { attempt, sentAt };
      return () => { if (sentRef.current === sent) sentRef.current = null; };
    },
    /** Puts away what the sheet holds, unless someone else may be here or nobody knows whose it is. `accountId` is from before this event. */
    keep(event: Event, held: { open: readonly OpenQuestion[]; drafts: Drafts; conversationId: string | null }): void {
      if (accountId !== null && isPilotVisibilityCheck(event)) keepQuestions(scopeKey, accountId, { ...held, sent: sentRef.current });
      setLeftIn(isKept(scopeKey) ? scopeKey : null);
    },
  };
}

"use client";

import { useRef, useState } from "react";

import type { ReviewCommand } from "@/domains/pilot/reviews/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { sendReview, type Refused, type ResultOf } from "./reviews-api";

/**
 * Sends one command at a time. A command keeps its key until an answer proves it or refuses it, so sending the same again after
 * a lost answer does it once.
 */
export function useReviewCommand(accountId: string) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Refused | null>(null);
  const kept = useRef<{ command: string; operationKey: string } | null>(null);
  const sending = useRef(false);

  async function send<C extends ReviewCommand>(command: C): Promise<{ done: ResultOf<C> } | Refused | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const text = JSON.stringify(command);
    const operationKey = kept.current?.command === text ? kept.current.operationKey : crypto.randomUUID();
    kept.current = { command: text, operationKey };
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const sent = await sendReview(accountId, operationKey, command);
    sending.current = false;
    setBusy(false);
    if (sent.ok) {
      kept.current = null;
      return { done: sent.value };
    }
    setProblem(sent);
    // Not after an ended sign-in: that would take the form away, with the words in it and the link to sign in beside it.
    if (sent.code === ACCOUNT_CHANGED) recheckAccount();
    return sent;
  }

  return { send, busy, problem, clear: () => setProblem(null) };
}

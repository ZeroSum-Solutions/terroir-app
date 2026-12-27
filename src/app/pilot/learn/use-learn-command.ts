"use client";

import { useRef, useState } from "react";

import type { LearnCommand } from "@/domains/pilot/learn/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount, sessionCount } from "@/lib/pilot/page-account";

import { sendLearn, type LearnProblem } from "./learn-api";

export type Sent = Awaited<ReturnType<typeof sendLearn>>;

/** Without a clear answer, or after a sign-in that ended, it may have been saved: the route asks who is here once more after the work. */
export const mayBeSaved = (sent: Sent) => !sent.ok && (sent.code === "unknown" || sent.code === "SETUP_AUTH_REQUIRED");
/**
 * Sends one command at a time for the account on screen; there is none before the first read. Each press gets a new key: the port
 * answers `unchanged` when it is already so, and an old key would bring back an old answer after it was changed on another device.
 */
export function useLearnCommand(accountId: string | null) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<LearnProblem & { pressed: true } | null>(null);
  const sending = useRef(false);

  /** Answers null when it was not sent, and when the answer was for the person before. */
  async function send(command: LearnCommand): Promise<Sent | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current || accountId === null) return null;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const started = sessionCount();
    const sent = await sendLearn({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
    sending.current = false;
    setBusy(false);
    if (started !== sessionCount()) return null;
    if (sent.ok) return sent;
    setProblem({ ...sent, pressed: true });
    // After a sign-in that ended the page stays as it is, with the way to sign in beside what was pressed.
    if (sent.code === ACCOUNT_CHANGED) recheckAccount();
    return sent;
  }

  return { send, busy, problem };
}

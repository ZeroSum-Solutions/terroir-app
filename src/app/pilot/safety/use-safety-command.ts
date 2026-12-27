"use client";

import { useRef, useState } from "react";

import type { SafetyCommand, SafetyResult } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { sendSafety, type Refused } from "./safety-api";

/**
 * Sends one command at a time. A report or a decision keeps its key until an answer proves it, so sending the same again
 * does it once. A block, a mute or an end of one gets a new key for each press: the port answers `unchanged` when it is
 * already so, and an old key would bring back an old answer after it was changed on another device.
 * A decision names what the case showed, so the same choice after the case was read again is another command. Each one
 * that was not saved for sure keeps its own key, so going back to an earlier one after trying another still sends it once.
 */
export function useSafetyCommand(accountId: string, onRefused?: (refused: Refused) => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Refused | null>(null);
  const kept = useRef(new Map<string, string>());
  const sending = useRef(false);

  async function send(command: SafetyCommand): Promise<SafetyResult | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const text = JSON.stringify(command);
    const operationKey = kept.current.get(text) ?? crypto.randomUUID();
    if ("memberId" in command) kept.current.clear();
    else kept.current.set(text, operationKey);
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const sent = await sendSafety({ version: 1, accountId, operationKey, command });
    sending.current = false;
    setBusy(false);
    if (sent.ok) {
      kept.current.clear();
      return sent.value;
    }
    setProblem(sent);
    if (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED") recheckAccount();
    onRefused?.(sent);
    return null;
  }

  /** For when the person leaves the question: what is sent later is a new command, and an old problem is no longer news. */
  function reset() {
    kept.current.clear();
    setProblem(null);
  }

  return { send, busy, problem: problem?.words ?? null, code: problem?.code ?? null, reset };
}

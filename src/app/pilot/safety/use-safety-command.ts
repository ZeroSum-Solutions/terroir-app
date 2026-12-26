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
 * A decision that is sent again goes out word for word, with what the case showed the first time. By then the case may have
 * been read again, with that very decision in it, and another key would decide twice.
 */
export function useSafetyCommand(accountId: string, onRefused?: (code: Refused["code"]) => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Refused | null>(null);
  const kept = useRef<{ question: string; operationKey: string; command: SafetyCommand } | null>(null);
  const sending = useRef(false);

  async function send(command: SafetyCommand): Promise<SafetyResult | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const question = JSON.stringify("seen" in command ? { ...command, seen: null } : command);
    const asked = kept.current?.question === question ? kept.current : { question, operationKey: crypto.randomUUID(), command };
    kept.current = "memberId" in command ? null : asked;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const sent = await sendSafety({ version: 1, accountId, operationKey: asked.operationKey, command: asked.command });
    sending.current = false;
    setBusy(false);
    if (sent.ok) {
      kept.current = null;
      return sent.value;
    }
    setProblem(sent);
    // These come only after the server has looked for the key, so the earlier try was not saved either.
    if (sent.code === "SAFETY_CASE_CHANGED" || sent.code === "SAFETY_ACTION_UNAVAILABLE") kept.current = null;
    if (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED") recheckAccount();
    onRefused?.(sent.code);
    return null;
  }

  /** For when the person leaves the question: what is sent later is a new command, and an old problem is no longer news. */
  function reset() {
    kept.current = null;
    setProblem(null);
  }

  return { send, busy, problem: problem?.words ?? null, code: problem?.code ?? null, reset };
}

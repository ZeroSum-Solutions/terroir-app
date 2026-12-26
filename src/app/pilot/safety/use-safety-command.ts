"use client";

import { useRef, useState } from "react";

import type { SafetyCommand, SafetyResult } from "@/domains/pilot/safety/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { sendSafety } from "./safety-api";

/** Sends one command at a time. The key is kept until an answer proves the command, so sending the same again does it once. */
export function useSafetyCommand(accountId: string) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const kept = useRef<{ command: string; operationKey: string } | null>(null);
  const sending = useRef(false);

  async function send(command: SafetyCommand): Promise<SafetyResult | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const text = JSON.stringify(command);
    if (kept.current?.command !== text) kept.current = { command: text, operationKey: crypto.randomUUID() };
    const sent = await sendSafety({ version: 1, accountId, operationKey: kept.current.operationKey, command });
    sending.current = false;
    setBusy(false);
    if (sent.ok) {
      kept.current = null;
      return sent.value;
    }
    setProblem(sent.words);
    if (sent.code === ACCOUNT_CHANGED) recheckAccount();
    return null;
  }

  return { send, busy, problem };
}

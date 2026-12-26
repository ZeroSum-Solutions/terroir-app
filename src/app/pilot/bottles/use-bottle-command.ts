"use client";

import { useRef, useState } from "react";

import type { BottleCommand, BottleReceipt } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { sendBottle, type Refused } from "./bottles-api";

/** Sends one command at a time. It keeps its key until a receipt comes, also after a refusal: that says nothing about an earlier try. So the same command is done once. */
export function useBottleCommand(accountId: string) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Refused | null>(null);
  const kept = useRef<{ command: string; operationKey: string } | null>(null);
  const sending = useRef(false);

  async function send(command: BottleCommand): Promise<BottleReceipt | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const text = JSON.stringify(command);
    const operationKey = kept.current?.command === text ? kept.current.operationKey : crypto.randomUUID();
    kept.current = { command: text, operationKey };
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const sent = await sendBottle({ version: 1, accountId, operationKey, command });
    sending.current = false;
    setBusy(false);
    if (sent.ok) {
      kept.current = null;
      return sent.value;
    }
    setProblem(sent);
    if (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED") recheckAccount();
    return null;
  }
  return { send, busy, problem };
}

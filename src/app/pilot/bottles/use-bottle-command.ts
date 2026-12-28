"use client";

import { useRef, useState } from "react";

import type { BottleCommand, BottleReceipt, BottlesRefusalCode, BottleState } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { sendBottle, UNKNOWN, type Refused } from "./bottles-api";

/**
 * The ledger's refusals that come after its search for the key. So after one of these an earlier try of the same command was not
 * saved either. It looks whose bottle it is, and at the grant, before its keys.
 */
const KEY_IS_NEW: ReadonlySet<string> = new Set<BottlesRefusalCode>(["BOTTLES_KEY_CONFLICT", "BOTTLES_CHANGED", "BOTTLES_UNDO_UNAVAILABLE"]);
/** How a command ended, for the page to say. */
export const savedWords = ({ replayed }: BottleReceipt, words: string) => (replayed ? "This was already saved, so it wasn’t written again." : words);

/** Sends one command at a time. It keeps its key until a receipt comes, also after a refusal: that says nothing about an earlier try. So the same command is done once. When the answer puts in doubt who is signed in, the page asks that at once and is hidden meanwhile. */
export function useBottleCommand(accountId: string) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Refused | null>(null);
  /** A refusal that no form has said, because its own was gone. The page says it. */
  const [missed, setMissed] = useState<Refused | null>(null);
  /** The bottle as the last receipt of a stock command had it. */
  const [state, setState] = useState<BottleState | null>(null);
  const kept = useRef<{ command: string; operationKey: string } | null>(null);
  const sending = useRef(false);
  /** Whether the form of what is on its way is gone. */
  const isLeft = useRef(false);
  /** How the last one was refused. The state is only there at the next render. */
  const last = useRef<Refused["code"] | null>(null);

  async function send(command: BottleCommand): Promise<BottleReceipt | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const text = JSON.stringify(command);
    const operationKey = kept.current?.command === text ? kept.current.operationKey : crypto.randomUUID();
    const isDoubted = last.current === "unknown" && kept.current?.command === text;
    kept.current = { command: text, operationKey };
    sending.current = true;
    isLeft.current = false;
    setBusy(true);
    setProblem(null);
    const answer = await sendBottle({ version: 1, accountId, operationKey, command });
    // Before anything else is made of it: what is on screen can be another person's.
    if (!answer.ok && (answer.code === ACCOUNT_CHANGED || answer.code === "SETUP_AUTH_REQUIRED")) recheckAccount();
    const sent = isDoubted && !answer.ok && !KEY_IS_NEW.has(answer.code) ? UNKNOWN : answer;
    sending.current = false;
    setBusy(false);
    last.current = sent.ok ? null : sent.code;
    if (sent.ok) {
      kept.current = null;
      if (sent.value.state) setState(sent.value.state);
      return sent.value;
    }
    if (isLeft.current && last.current !== "unknown") setMissed(sent); else setProblem(sent);
    return null;
  }
  /** For when a question is opened: an old problem is no longer news. The key stays, so the same command is still done once. */
  function reset() {
    setProblem(null);
    setMissed(null);
  }
  /** For when its form goes. `isRead`: the person has read there how it was refused. */
  function leave(isRead: boolean) {
    isLeft.current = sending.current;
    if (problem === null || problem.code === "unknown") return;
    setProblem(null);
    if (!isRead) setMissed(problem);
  }
  return { send, busy, problem, missed, state, reset, leave, lastCode: () => last.current };
}

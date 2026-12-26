"use client";

import { useRef, useState } from "react";

import { isStockCommand, type BottleCommand, type BottleReceipt, type BottlesRefusalCode, type OwnBottle } from "@/domains/pilot/bottles/port";

import { sendBottle, UNKNOWN, type Refused } from "./bottles-api";

/** The refusals that come after the search for the key. So after one of these an earlier try of the same command was not saved either. The ledger looks whose bottle it is, and at the grant, before its keys. Bottles' own functions look for the key first. */
const KEY_IS_NEW: Record<"own" | "ledger", ReadonlySet<string>> = {
  own: new Set<BottlesRefusalCode>(["BOTTLES_KEY_CONFLICT", "BOTTLES_NOT_FOUND", "BOTTLES_CHANGED", "BOTTLES_UNDO_UNAVAILABLE", "BOTTLES_CLAIM_CHANGED", "BOTTLES_CLAIMS_FULL", "BOTTLES_DATE_AHEAD"]),
  ledger: new Set<BottlesRefusalCode>(["BOTTLES_KEY_CONFLICT", "BOTTLES_CHANGED", "BOTTLES_UNDO_UNAVAILABLE"]),
};
const isLedgers = (command: BottleCommand) => isStockCommand(command) && command.kind !== "take_out" && command.kind !== "put_back";
/** How a command ended, for the page to say. */
export const savedWords = ({ replayed }: BottleReceipt, words: string) => (replayed ? "This was already saved, so it wasn’t written again." : words);

/** Sends one command at a time. It keeps its key until a receipt comes, also after a refusal: that says nothing about an earlier try. So the same command is done once. After a refusal the page reads again, and that finds out whether somebody else is signed in. */
export function useBottleCommand(accountId: string) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Refused | null>(null);
  /** A refusal that no form has said, because its own was gone. The page says it. */
  const [missed, setMissed] = useState<Refused | null>(null);
  /** The bottle as the last receipt of a stock command had it. */
  const [after, setAfter] = useState<Pick<OwnBottle, "state" | "gone"> | null>(null);
  const kept = useRef<{ command: string; operationKey: string } | null>(null);
  const sending = useRef(false);
  /** Whether the form of what is on its way is gone. */
  const isLeft = useRef(false);
  /** Whether the last answer left it open. The state is only there at the next render. */
  const unknown = useRef(false);

  async function send(command: BottleCommand): Promise<BottleReceipt | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const text = JSON.stringify(command);
    const operationKey = kept.current?.command === text ? kept.current.operationKey : crypto.randomUUID();
    const isDoubted = unknown.current && kept.current?.command === text;
    kept.current = { command: text, operationKey };
    sending.current = true;
    isLeft.current = false;
    setBusy(true);
    setProblem(null);
    const answer = await sendBottle({ version: 1, accountId, operationKey, command });
    const sent = isDoubted && !answer.ok && !KEY_IS_NEW[isLedgers(command) ? "ledger" : "own"].has(answer.code) ? UNKNOWN : answer;
    sending.current = false;
    setBusy(false);
    unknown.current = !sent.ok && sent.code === "unknown";
    if (sent.ok) {
      kept.current = null;
      if (sent.value.state) setAfter({ state: sent.value.state, gone: command.kind === "take_out" });
      return sent.value;
    }
    if (isLeft.current && !unknown.current) setMissed(sent); else setProblem(sent);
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
  return { send, busy, problem, missed, after, reset, leave, isUnknown: () => unknown.current };
}

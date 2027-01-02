"use client";

import { useRef, useState } from "react";

import type { BottleCommand, BottleReceipt, BottlesRefusalCode, Claim, OwnBottle } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { sendBottle, UNKNOWN, type Refused } from "./bottles-api";
import { isSameClaim } from "./claim-check";

/**
 * The ledger's refusals that come after its search for the key. So after one of these an earlier try of the same command was not
 * saved either. It looks whose bottle it is, and at the grant, before its keys. So does the correction of a year. A claim looks for its key first.
 */
const KEY_IS_NEW: ReadonlySet<string> = new Set<BottlesRefusalCode>(["BOTTLES_KEY_CONFLICT", "BOTTLES_CHANGED", "BOTTLES_UNDO_UNAVAILABLE", "BOTTLES_CLAIM_CHANGED", "BOTTLES_CLAIMS_FULL", "BOTTLES_DATE_AHEAD"]);
/** The bottle when a stock command was done. */
export type BottleAfter = Pick<OwnBottle, "state" | "gone">;
/** How a command ended, for the page to say. */
export const savedWords = ({ replayed }: BottleReceipt, words: string) => (replayed ? "This was already saved, so it wasn’t written again." : words);

/** Sends one command at a time. It keeps its key until a receipt comes, also after a refusal: that says nothing about an earlier try. So the same command is done once. When the answer puts in doubt who is signed in, the page asks that at once and is hidden meanwhile. */
export function useBottleCommand(accountId: string) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Refused | null>(null);
  /** A refusal that no form has said, because its own was gone. The page says it. */
  const [missed, setMissed] = useState<Refused | null>(null);
  /** Nobody knows if it was saved, and its form is gone without the person closing it. The same thing under a new key could be written twice, so they look first. */
  const [isUnseen, setUnseen] = useState(false);
  /** The bottle as the last receipt of a stock command had it. */
  const [after, setAfter] = useState<BottleAfter | null>(null);
  const kept = useRef<{ command: string; operationKey: string; /** What a new line says. */ claim: Claim | null } | null>(null);
  const sending = useRef(false);
  /** Whether the form of what is on its way is gone. */
  const isLeft = useRef(false);
  /** How the last one was refused. The state is only there at the next render. */
  const last = useRef<Refused | null>(null);
  /** The same as the server said it, also when an earlier try leaves it open whether it was saved. */
  const heard = useRef<Refused | null>(null);

  /** The receipt, or null when there is none. Undefined for a second press that came before the button was drawn as busy: the first one still brings its answer. */
  async function send(command: BottleCommand): Promise<BottleReceipt | null | undefined> {
    if (sending.current) return undefined;
    const text = JSON.stringify(command);
    const operationKey = kept.current?.command === text ? kept.current.operationKey : crypto.randomUUID();
    const isDoubted = last.current?.code === "unknown" && kept.current?.command === text;
    kept.current = { command: text, operationKey, claim: command.kind === "add_claim" ? command.claim : null };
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
    last.current = sent.ok ? null : sent;
    heard.current = answer.ok ? null : answer;
    if (sent.ok) {
      kept.current = null;
      if (sent.value.state) setAfter({ state: sent.value.state, gone: command.kind === "take_out" });
      return sent.value;
    }
    if (isLeft.current && sent.code !== "unknown") setMissed(sent); else setProblem(sent);
    if (isLeft.current && sent.code === "unknown") setUnseen(true);
    return null;
  }
  /** For when a question is opened: an old problem is no longer news. The key stays, so the same command is still done once. */
  function reset() {
    setProblem(null);
    setMissed(null);
    setUnseen(false);
  }
  /** The person has looked at the bottle, and goes on. */
  const seen = () => setUnseen(false);
  /** For when a line was taken back. If it ever said what an earlier try said, that try wrote it after all, and the same words again are a new line. */
  function forgetClaim(ever: readonly { said: Claim }[]) {
    const claim = kept.current?.claim;
    if (claim && ever.some(({ said }) => isSameClaim(claim, said))) kept.current = null;
  }
  /** For when its form goes. `isRead`: the person has read there how it was refused. */
  function leave(isRead: boolean) {
    isLeft.current = sending.current;
    if (problem?.code === "unknown" && !isRead) setUnseen(true);
    if (problem === null || problem.code === "unknown") return;
    setProblem(null);
    if (!isRead) setMissed(problem);
  }
  return { send, busy, problem, missed, isUnseen, seen, after, reset, forgetClaim, leave, last: () => last.current, heard: () => heard.current };
}

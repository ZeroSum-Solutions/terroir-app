"use client";

import { useCallback, useRef, useState } from "react";

import { TEAM_MAX, TEAMS_PER_PERSON, WAITING_CLAIMS_MAX, type ProducerCommand, type ProducerResult } from "@/domains/pilot/producers/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";
import { useAnswerGuard } from "../setup/setup-api";
import { sendProducers, type Refused } from "./producers-api";

/** One code stands for three limits, and the command tells which one was met. */
const FULL: Partial<Record<ProducerCommand["kind"], string>> = {
  claim: `You already have ${WAITING_CLAIMS_MAX} claims waiting. Take one back under “Your producers” first.`,
  answer_invite: `You can be on ${TEAMS_PER_PERSON} teams at most. Leave one first.`,
  invite: `This team is full. It can have ${TEAM_MAX} people and invitations together.`,
};

/**
 * Sends one command at a time. It keeps its key until an answer proves what became of it, so sending the same again does it
 * once. An answer that comes after the person left the screen, or for the account that was here before, does nothing here.
 */
export function useProducerCommand(accountId: string) {
  const [busy, setBusy] = useState<ProducerCommand | null>(null);
  const [problem, setProblem] = useState<(Refused & { /** What was sent. */ command: ProducerCommand }) | null>(null);
  const kept = useRef<{ text: string; operationKey: string } | null>(null);
  const sending = useRef(false);
  const guard = useAnswerGuard();
  const forget = useCallback(() => { kept.current = null; }, []);
  const reset = useCallback(() => { forget(); setProblem(null); }, [forget]);

  async function send(command: ProducerCommand): Promise<ProducerResult | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const text = JSON.stringify(command);
    const operationKey = kept.current?.text === text ? kept.current.operationKey : crypto.randomUUID();
    kept.current = { text, operationKey };
    sending.current = true;
    setBusy(command);
    setProblem(null);
    const stillHere = guard();
    const sent = await sendProducers({ version: 1, accountId, operationKey, command });
    sending.current = false;
    setBusy(null);
    if (!stillHere()) return null;
    // The end of the sign-in, or a wait for too many tries, proves nothing about what was sent before with this key.
    if (sent.ok || !["unknown", "SETUP_AUTH_REQUIRED", "SAFETY_SLOW_DOWN"].includes(sent.code)) kept.current = null;
    if (sent.ok) return sent.value;
    setProblem({ ...sent, words: (sent.code === "PRODUCER_FULL" && FULL[command.kind]) || sent.words, command });
    if (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED") recheckAccount();
    return null;
  }

  return {
    send, busy, problem, /** For when the person leaves the question. What is sent later is a new command, or an old key would bring back an old answer. */
    reset, /** The same, with the problem still on screen. */ forget,
  };
}

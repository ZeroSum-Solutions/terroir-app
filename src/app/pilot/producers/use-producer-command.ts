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
 * These come before the server looks what became of an earlier try with the same key, so they say nothing about it. Every other
 * refusal comes after that, also SAFETY_SLOW_DOWN: if the earlier one had been carried out, its answer would have come again.
 */
const PROVES_NOTHING: readonly Refused["code"][] = ["SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", "PRODUCER_REQUEST_INVALID", "not_ready", "refused"];
/** After these the same press sends the same key. */
const KEEPS_KEY: readonly Refused["code"][] = ["SETUP_AUTH_REQUIRED", "SAFETY_SLOW_DOWN"];
const STILL = "We still don’t know if this was saved.";

/**
 * Sends one command at a time. It keeps its key until an answer proves what became of it, so sending the same again does it
 * once. Until then the problem stays `unknown`, whatever else keeps the next try from being carried out. An answer that comes
 * after the person left the screen, or for the account that was here before, does nothing here.
 */
export function useProducerCommand(accountId: string) {
  const [busy, setBusy] = useState<ProducerCommand | null>(null);
  const [problem, setProblem] = useState<(Refused & { /** What was sent. */ command: ProducerCommand }) | null>(null);
  const kept = useRef<{ text: string; operationKey: string; /** It may have been carried out. */ maybe: boolean } | null>(null);
  const sending = useRef(false);
  const guard = useAnswerGuard();
  const reset = useCallback(() => { kept.current = null; setProblem(null); }, []);

  async function send(command: ProducerCommand): Promise<ProducerResult | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const text = JSON.stringify(command);
    const { operationKey, maybe } = kept.current = kept.current?.text === text ? kept.current : { text, operationKey: crypto.randomUUID(), maybe: false };
    sending.current = true;
    setBusy(command);
    setProblem(null);
    const stillHere = guard();
    const sent = await sendProducers({ version: 1, accountId, operationKey, command });
    sending.current = false;
    setBusy(null);
    if (!stillHere()) return null;
    const isOpen = !sent.ok && (sent.code === "unknown" || (maybe && PROVES_NOTHING.includes(sent.code)));
    kept.current = isOpen || (!sent.ok && KEEPS_KEY.includes(sent.code)) ? { text, operationKey, maybe: isOpen } : null;
    if (sent.ok) return sent.value;
    const words = (sent.code === "PRODUCER_FULL" && FULL[command.kind]) || sent.words;
    // Most of these say that nothing was saved, and that is true of this try alone.
    setProblem(isOpen && sent.code !== "unknown" ? { ...sent, code: "unknown", words: sent.code === "SETUP_AUTH_REQUIRED" ? `${STILL} ${words}` : `${STILL} The last try didn’t go through.`, command } : { ...sent, words, command });
    if (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED") recheckAccount();
    return null;
  }

  return {
    send, busy, problem, /** For when the person leaves the question. What is sent later is a new command, or an old key would bring back an old answer. */
    reset,
  };
}

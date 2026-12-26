"use client";

import { useEffect, useRef, useState } from "react";

import type { MemberCommand } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { finishRequestKey, requestKeyFor, settleRequestKey, useAnswerGuard } from "../setup/setup-api";
import { sendPeople } from "./people-api";

/** A command as a screen writes it. The account and the key are added here. A password is never one of these. */
type Asked = MemberCommand extends infer C ? C extends { kind: "delete_account" | "join" } ? never : C extends MemberCommand ? Omit<C, "version" | "accountId" | "operationKey"> : never : never;

/**
 * Sends one signed-in command at a time. The key belongs to `slot` and to exactly this body, so sending the same thing again
 * after a lost answer does it once. Use one slot for all commands about one thing, so that another command drops the older key.
 * Such an answer tells what happened then, which may not be what is stored now: read again after it.
 */
export function useCommand(accountId: string, onSomeoneElse: (message: string) => void) {
  const [sending, setSending] = useState(false);
  // Set at once, so a second press in the same moment sends nothing.
  const inFlight = useRef(false);
  const answerGuard = useAnswerGuard();
  const slots = useRef(new Set<string>());

  // A key without an answer holds what was sent, and this may be a shared tablet. The page reads what is stored when it opens.
  useEffect(() => {
    const kept = slots.current;
    const forget = () => { for (const slot of kept) finishRequestKey(accountId, slot); kept.clear(); };
    window.addEventListener("pagehide", forget);
    return () => { window.removeEventListener("pagehide", forget); forget(); };
  }, [accountId]);

  /** Null when there is nothing to say here: it was not sent, or the answer is for someone who has left. */
  async function run<K extends Asked["kind"]>(slot: string, asked: Extract<Asked, { kind: K }>) {
    if (inFlight.current) return null;
    inFlight.current = true;
    slots.current.add(slot);
    setSending(true);
    const current = answerGuard();
    const command = { version: 1, accountId, operationKey: requestKeyFor(accountId, slot, asked), ...asked } as unknown as Extract<MemberCommand, { kind: K }>;
    const sent = await sendPeople(command);
    if (!current()) return null;
    inFlight.current = false;
    setSending(false);
    settleRequestKey(accountId, slot, sent);
    if (!sent.ok && sent.code === ACCOUNT_CHANGED) { onSomeoneElse(sent.message); return null; }
    return sent;
  }
  return { sending, run };
}

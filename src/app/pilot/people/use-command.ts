"use client";

import { useEffect, useRef, useState } from "react";

import type { MemberCommand } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { finishRequestKey, outcomeUnknown, requestKeyFor, settleRequestKey, useAnswerGuard, type Refused, type Sent } from "../setup/setup-api";
import { NOT_READY, sendPeople } from "./people-api";

/** A command as a screen writes it. The account and the key are added here. A password is never one of these. */
type Asked = MemberCommand extends infer C ? C extends { kind: "delete_account" | "join" } ? never : C extends MemberCommand ? Omit<C, "version" | "accountId" | "operationKey"> : never : never;

/** Goes behind a refusal while an earlier send still has no answer: the refusal says nothing about that one. */
export const STILL_UNKNOWN = "We still don't know if what you sent before that was saved.";
/** Whether a send may have been done. A throttle and a part that is not built turn it away before anything is done. */
export const maybeDone = (sent: Sent<unknown>): boolean => !sent.ok && outcomeUnknown(sent) && sent.status !== 429 && sent.code !== NOT_READY;

/** What to say of a refusal or a fault. The words of a server that did nothing just now would deny an earlier send that may have been done. */
export const wordsAfter = (earlier: boolean, { code, message }: Refused): string => earlier && code !== "NO_ANSWER" ? `${message} ${STILL_UNKNOWN}` : message;

/**
 * Sends one signed-in request at a time, for any part of the consumer side. The key belongs to `slot` and to exactly this body,
 * so sending the same thing again after a lost answer does it once. Use one slot for all commands about one thing, so that another
 * command drops the older key. Such an answer tells what happened then, which may not be what is stored now: read again after it.
 */
export function useKeyed(accountId: string, onSomeoneElse: (message: string) => void) {
  const [sending, setSending] = useState(false);
  // Set at once, so a second press in the same moment sends nothing.
  const inFlight = useRef(false);
  const answerGuard = useAnswerGuard(), turn = useRef(0);
  const slots = useRef(new Set<string>());
  /** The same keys for as long as this page is open. The storage of the tab may be full or switched off, and a try again must not do it twice. */
  const keys = useRef(new Map<string, { key: string; text: string }>());

  // A key without an answer holds what was sent, and this may be a shared tablet. The page reads what is stored when it opens.
  useEffect(() => {
    const kept = slots.current, inMemory = keys.current;
    const forget = () => { for (const slot of kept) finishRequestKey(accountId, slot); kept.clear(); };
    window.addEventListener("pagehide", forget);
    return () => {
      window.removeEventListener("pagehide", forget);
      forget();
      inMemory.clear();
      // The next account can send at once, and an answer to this one is no news for it.
      turn.current += 1;
      inFlight.current = false;
      setSending(false);
    };
  }, [accountId]);

  /** Null when there is nothing to say here: it was not sent, or the answer is for someone who has left. */
  async function run<T>(slot: string, body: object, send: (operationKey: string) => Promise<Sent<T>>): Promise<Sent<T> | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    slots.current.add(slot);
    setSending(true);
    const current = answerGuard(), mine = turn.current;
    const text = JSON.stringify(body), before = keys.current.get(slot);
    const key = before?.text === text ? before.key : requestKeyFor(accountId, slot, body);
    keys.current.set(slot, { key, text });
    const sent = await send(key);
    if (!current() || turn.current !== mine) return null;
    inFlight.current = false;
    setSending(false);
    settleRequestKey(accountId, slot, sent);
    if (!outcomeUnknown(sent)) keys.current.delete(slot);
    if (!sent.ok && sent.code === ACCOUNT_CHANGED) { onSomeoneElse(sent.message); return null; }
    return sent;
  }
  /** Ends the key of a command that is known to be over, so that the same body is a new command. */
  const forget = (slot: string) => { keys.current.delete(slot); finishRequestKey(accountId, slot); };
  return { sending, run, forget };
}

/** `useKeyed` for the People commands. */
export function useCommand(accountId: string, onSomeoneElse: (message: string) => void) {
  const { sending, run: runKeyed, forget } = useKeyed(accountId, onSomeoneElse);
  const run = <K extends Asked["kind"]>(slot: string, asked: Extract<Asked, { kind: K }>) =>
    runKeyed(slot, asked, (operationKey) => sendPeople({ version: 1, accountId, operationKey, ...asked } as unknown as Extract<MemberCommand, { kind: K }>));
  return { sending, run, forget };
}

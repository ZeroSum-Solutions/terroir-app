"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { InboxCommand } from "@/domains/pilot/inbox/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { sendInbox, type Refused, type ResultOf, type Sent } from "./inbox-api";

/** The commands that say how things should be. A message is not one of them: sent twice, it would be there twice. */
export type Settling = Exclude<InboxCommand, { kind: "send" }>;

/** Does what an answer leads to only while this part of the page is still there. Nobody is taken away from where they went since. */
export function useWhileHere() {
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  return useCallback((then: () => void) => { if (here.current) then(); }, []);
}

/**
 * Sends one command at a time, with a new key for each press: when it is already so, the answer is `unchanged`, and an old key
 * would bring back an old answer after something was changed on another device.
 */
export function useInboxCommand(accountId: string) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Refused | null>(null);
  const sending = useRef(false);

  const post = <C extends Settling>(command: C): Promise<Sent<ResultOf<C>>> => sendInbox({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
  /** For a command that goes with something else before or after it. Null for a second press that came before the button was drawn as busy. */
  async function run<T>(task: () => Promise<Sent<T>>): Promise<Sent<T> | null> {
    if (sending.current) return null;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const sent = await task();
    sending.current = false;
    setBusy(false);
    if (!sent.ok) {
      setProblem(sent);
      if (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED") recheckAccount();
    }
    return sent;
  }

  return { post, run, send: <C extends Settling>(command: C) => run(() => post(command)), busy, problem, forget: () => setProblem(null) };
}

"use client";

import { useEffect, useRef, useState } from "react";

import type { StoryCommand } from "@/domains/pilot/story/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { readAfter, sendStory, type Refused } from "./story-api";

/**
 * Sends one command at a time. Each press gets a new key: the port answers `unchanged` when it is already so, and an old
 * key would bring back an old answer after the watch was changed on another device.
 */
export function useWatch(accountId: string) {
  const [busy, setBusy] = useState<StoryCommand["kind"] | null>(null);
  const [problem, setProblem] = useState<Refused | null>(null);
  const sending = useRef<Promise<unknown> | null>(null);
  useEffect(() => () => { if (sending.current) readAfter(sending.current); }, []);

  /** False when it was refused, or when a command was on its way. After no clear answer it may have been carried out. */
  async function send(command: StoryCommand): Promise<boolean | "unknown"> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return false;
    setBusy(command.kind);
    setProblem(null);
    const answer = sendStory({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
    sending.current = answer;
    const sent = await answer;
    sending.current = null;
    setBusy(null);
    if (sent.ok) return true;
    setProblem(sent);
    if (sent.code === ACCOUNT_CHANGED || sent.code === "SETUP_AUTH_REQUIRED") recheckAccount();
    return sent.code === "unknown" ? "unknown" : false;
  }

  return { send, busy, problem, forget: () => setProblem(null) };
}

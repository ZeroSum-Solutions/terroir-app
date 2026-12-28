"use client";

import { useRef, useState } from "react";

import type { LearnCommand } from "@/domains/pilot/learn/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount, sessionCount } from "@/lib/pilot/page-account";

import { sendLearn, stillThere, type LearnProblem } from "./learn-api";

export type Sent = Awaited<ReturnType<typeof sendLearn>>;
/** Something sent that may have been carried out, and the key it went under. */
export type Unsure = { text: string; key: string };

/** Without a clear answer, or after a sign-in that ended, it may have been saved: the route asks who is here once more after the work. */
export const mayBeSaved = (sent: Sent) => !sent.ok && (sent.code === "unknown" || sent.code === "SETUP_AUTH_REQUIRED");
/** Refused before the server looks a key up, by the order of checks in the port. That says nothing about an earlier send under the same key. */
const BEFORE_THE_KEY: readonly LearnProblem["code"][] = ["unknown", "refused", "not_ready", "age_needed", "SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", ACCOUNT_CHANGED, "PEOPLE_NOT_JOINED", "LEARN_REQUEST_INVALID"];

/**
 * Sends one command at a time for the account on screen; there is none before the first read. A form for a lesson gives what it sent
 * `earlier` without a clear answer, and keeps `unsure` with its words: the same text goes out under the same key again, also after a
 * reload, so it is carried out once. The others get a new key for each press: the port answers `unchanged` when it is already so,
 * and an old key would bring back an old answer after it was changed on another device.
 */
export function useLearnCommand(accountId: string | null, earlier?: Unsure[]) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<LearnProblem & { pressed: true } | null>(null);
  const [unsure, setUnsure] = useState(earlier ?? []);
  const sending = useRef(false);

  /** Answers null when it was not sent, and when the answer was for the person before. */
  async function send(command: LearnCommand): Promise<Sent | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current || accountId === null) return null;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const text = JSON.stringify(command);
    const again = earlier && unsure.find((one) => one.text === text);
    const now = again ?? { text, key: crypto.randomUUID() };
    if (!again) setUnsure([...unsure, now]);
    const started = sessionCount();
    let sent: Sent = await sendLearn({ version: 1, accountId, operationKey: now.key, command });
    if (sent.ok && sent.result.replayed) sent = await stillThere(sent.result) ?? sent;
    sending.current = false;
    setBusy(false);
    if (started !== sessionCount()) return null;
    if (sent.ok || (again ? !BEFORE_THE_KEY.includes(sent.code) : !mayBeSaved(sent))) setUnsure(unsure.filter((one) => one !== again));
    if (sent.ok) return sent;
    setProblem({ ...sent, pressed: true });
    // After a sign-in that ended the page stays as it is, with the way to sign in beside what was pressed.
    if (sent.code === ACCOUNT_CHANGED) recheckAccount();
    return sent;
  }

  return { send, busy, problem, unsure, /** For when the person has dealt with the problem. */ reset: () => setProblem(null), /** And when what was sent before doesn't matter any more. */ forget: () => setUnsure([]) };
}

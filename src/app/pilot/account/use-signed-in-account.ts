"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { confirmAccount, isOvertaken, startCheck } from "@/lib/pilot/page-account";
import { readFetch } from "@/lib/pilot/read-fetch";
import { signedInAccountSchema, type SignedInAccount } from "@/lib/pilot/account-contract";
import { clearSetupStorage } from "../setup/setup-api";

export type HeldAccount = { accountId: string; hasEmail: boolean };
export type AccountState =
  /** `held`: who was here before a mere return to the tab, without the email. A real session change holds no one. */
  | { kind: "loading"; held: HeldAccount | null }
  | { kind: "signed-out" | "unavailable" }
  | { kind: "ready"; account: SignedInAccount };

/**
 * Who is signed in, read from the server. Every session event drops the shown email at once and reads it again, and a
 * late answer to an earlier read is ignored, so the previous person's email is never on screen.
 */
export function useSignedInAccount(): { state: AccountState; session: number; reload: () => void } {
  const [state, setState] = useState<AccountState>({ kind: "loading", held: null });
  const [revision, setRevision] = useState(0);
  // Counts real session changes, so a screen can start over what belonged to the person before.
  const [session, setSession] = useState(0);
  const readRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const changed = (event: Event) => {
      // At once: its answer may land before the page draws again.
      readRef.current?.abort();
      const sameSession = isPilotVisibilityCheck(event);
      setState((previous) => ({ kind: "loading", held: sameSession ? heldAccount(previous) : null }));
      setRevision((value) => value + 1);
      if (!sameSession) setSession((value) => value + 1);
    };
    window.addEventListener("terroir:session-changed", changed);
    return () => window.removeEventListener("terroir:session-changed", changed);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    readRef.current = controller;
    // Numbered when it is sent: one that a sign-out held back or stopped may be answered about someone else.
    let sent = 0;
    void readAccount(controller.signal, () => { sent = startCheck(); }).then((next) => {
      if (controller.signal.aborted) return;
      const check = sent || startCheck();
      // Another screen's newer check was answered first, so this one asks again.
      if (isOvertaken(check, next.kind === "ready" ? next.account.accountId : null)) return setRevision((value) => value + 1);
      // Someone else than before starts every screen over, through the listener above.
      if (next.kind === "ready" && !confirmAccount(next.account.accountId, check)) return;
      // Setup typing another account left in this tab goes; this account's own stays.
      if (next.kind === "ready") clearSetupStorage(next.account.accountId);
      setState(next);
    });
    return () => controller.abort();
  }, [revision]);

  const reload = useCallback(() => {
    readRef.current?.abort();
    setState({ kind: "loading", held: null });
    setRevision((value) => value + 1);
  }, []);
  return { state, session, reload };
}

/** The account a screen is about, if it is known. */
export function heldAccount(state: AccountState): HeldAccount | null {
  if (state.kind === "ready") return { accountId: state.account.accountId, hasEmail: state.account.email !== null };
  return state.kind === "loading" ? state.held : null;
}

async function readAccount(signal: AbortSignal, onSend: () => void): Promise<AccountState> {
  try {
    const response = await readFetch("/api/pilot/account", { cache: "no-store", signal, onSend });
    if (response.status === 401) return { kind: "signed-out" };
    const parsed = response.ok ? signedInAccountSchema.safeParse(await response.json()) : null;
    return parsed?.success ? { kind: "ready", account: parsed.data } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}

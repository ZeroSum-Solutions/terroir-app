"use client";

import { useCallback, useEffect, useState } from "react";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { confirmAccount } from "@/lib/pilot/page-account";
import { signedInAccountSchema, type SignedInAccount } from "@/lib/pilot/account-contract";
import { clearSetupStorage } from "../setup/setup-api";

export type AccountState =
  /** `heldAccountId`: who was here before a mere return to the tab. A real session change holds no one. */
  | { kind: "loading"; heldAccountId: string | null }
  | { kind: "signed-out" | "unavailable" }
  | { kind: "ready"; account: SignedInAccount };

/**
 * Who is signed in, read from the server. Every session event drops the shown email at once and reads it again, and a
 * late answer to an earlier read is ignored, so the previous person's email is never on screen.
 */
export function useSignedInAccount(): { state: AccountState; session: number; reload: () => void } {
  const [state, setState] = useState<AccountState>({ kind: "loading", heldAccountId: null });
  const [revision, setRevision] = useState(0);
  // Counts real session changes, so a screen can start over what belonged to the person before.
  const [session, setSession] = useState(0);

  useEffect(() => {
    const changed = (event: Event) => {
      const sameSession = isPilotVisibilityCheck(event);
      setState((previous) => ({ kind: "loading", heldAccountId: sameSession ? accountIdOf(previous) : null }));
      setRevision((value) => value + 1);
      if (!sameSession) setSession((value) => value + 1);
    };
    window.addEventListener("terroir:session-changed", changed);
    return () => window.removeEventListener("terroir:session-changed", changed);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void readAccount(controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      // Someone else than before starts every screen over, through the listener above.
      if (next.kind === "ready" && !confirmAccount(next.account.accountId)) return;
      // Setup typing another account left in this tab goes; this account's own stays.
      if (next.kind === "ready") clearSetupStorage(next.account.accountId);
      setState(next);
    });
    return () => controller.abort();
  }, [revision]);

  const reload = useCallback(() => {
    setState({ kind: "loading", heldAccountId: null });
    setRevision((value) => value + 1);
  }, []);
  return { state, session, reload };
}

function accountIdOf(state: AccountState): string | null {
  if (state.kind === "ready") return state.account.accountId;
  return state.kind === "loading" ? state.heldAccountId : null;
}

async function readAccount(signal: AbortSignal): Promise<AccountState> {
  try {
    const response = await fetch("/api/pilot/account", { cache: "no-store", signal });
    if (response.status === 401) return { kind: "signed-out" };
    const parsed = response.ok ? signedInAccountSchema.safeParse(await response.json()) : null;
    return parsed?.success ? { kind: "ready", account: parsed.data } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}

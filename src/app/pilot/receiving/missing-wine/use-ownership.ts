"use client";
import { useCallback, useEffect, useState } from "react";
import { setupStatusViewSchema } from "@/domains/setup/onboarding-contract";
import { sendSetup } from "../../setup/setup-api";
import type { PilotScopeView } from "../receiving-api";

export type Ownership = { state: "checking" | "owner" | "other" | "unavailable"; message: string | null; retry: () => void };

/**
 * Whether this account owns this restaurant, from the same status Set up reads. It is asked only once a wine is
 * missing, and only decides what is shown: adding a wine is refused by the server for anyone who is not an owner.
 */
export function useOwnership(scope: PilotScopeView, wanted: boolean): Ownership {
  const { actorUserId, businessId } = scope;
  const [round, setRound] = useState(0);
  const asked = `${actorUserId}:${businessId}:${round}`;
  const [answer, setAnswer] = useState<{ asked: string; state: "owner" | "other" | "unavailable"; message: string | null } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    void sendSetup("/api/pilot/setup", setupStatusViewSchema, { signal: controller.signal }).then((sent) => {
      if (controller.signal.aborted) return;
      if (!sent.ok) { setAnswer({ asked, state: "unavailable", message: sent.message }); return; }
      if (sent.data.accountId !== actorUserId) { setAnswer({ asked, state: "unavailable", message: "Your sign-in changed. Reload this page." }); return; }
      setAnswer({ asked, message: null, state: sent.data.actor === "active" && sent.data.owned.some((owned) => owned.businessId === businessId) ? "owner" : "other" });
    });
    return () => controller.abort();
  }, [wanted, asked, actorUserId, businessId]);
  const retry = useCallback(() => setRound((value) => value + 1), []);
  const known = answer?.asked === asked ? answer : null;
  return { state: known?.state ?? "checking", message: known?.message ?? null, retry };
}

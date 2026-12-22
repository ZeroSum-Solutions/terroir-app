"use client";
import { useEffect, useMemo, useState } from "react";

import { loadReceiveAccess } from "./receive-access-api";
import type { PilotScopeView } from "./receiving-api";

/**
 * What this person may do on the receiving screen, read before any action is
 * offered.
 *
 * The receiving screen opens on catalog access alone (`/api/pilot/catalog`),
 * but the stock ledger refuses a receipt without `can_receive`
 * (0153_stock_ledger.sql, the grant check before STOCK_PERMISSION_DENIED).
 * The history endpoint answers with the same authority decision the server
 * uses (`createAuthorityAdapter().decide`), so the screen asks it first.
 *
 * "unknown" means the read failed. The form stays available then: the server
 * still decides every receipt, and hiding the job from someone who may do it
 * on a passing network fault would cost more than one refused save.
 */
export type ReceiveAccess =
  | { kind: "checking" }
  | { kind: "unknown" }
  | { kind: "known"; canReceive: boolean; canCorrect: boolean };

export function useReceiveAccess(scope: PilotScopeView | null): ReceiveAccess {
  const key = scope ? `${scope.actorUserId ?? ""}:${scope.businessId}:${scope.venueId}` : "";
  const stable = useMemo(() => scope, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const [result, setResult] = useState<{ key: string; access: ReceiveAccess } | null>(null);
  useEffect(() => {
    if (!stable) return;
    const controller = new AbortController();
    loadReceiveAccess(stable, controller.signal).then(
      (value) => { if (!controller.signal.aborted) setResult({ key, access: { kind: "known", ...value } }); },
      () => { if (!controller.signal.aborted) setResult({ key, access: { kind: "unknown" } }); },
    );
    return () => controller.abort();
  }, [stable, key]);
  if (!scope) return { kind: "checking" };
  return result?.key === key ? result.access : { kind: "checking" };
}

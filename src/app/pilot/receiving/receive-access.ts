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

/** A stalled read never holds the screen: after this the server alone decides. */
export const ACCESS_READ_MS = 6_000;

export function useReceiveAccess(scope: PilotScopeView | null): ReceiveAccess {
  const key = scope ? `${scope.actorUserId ?? ""}:${scope.businessId}:${scope.venueId}` : "";
  // A new object each time the key changes, passing through null while access is re-checked,
  // so an answer from before the check is never reused for the same person and venue.
  const request = useMemo(() => (scope ? { scope } : null), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const [result, setResult] = useState<{ request: object; access: ReceiveAccess } | null>(null);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const settle = (access: ReceiveAccess) => { if (!controller.signal.aborted) { clearTimeout(timer); setResult({ request, access }); } };
    const timer = setTimeout(() => { settle({ kind: "unknown" }); controller.abort(); }, ACCESS_READ_MS);
    loadReceiveAccess(request.scope, controller.signal).then(
      (value) => settle({ kind: "known", ...value }),
      () => settle({ kind: "unknown" }),
    );
    return () => { clearTimeout(timer); controller.abort(); };
  }, [request]);
  if (!scope || !request) return { kind: "checking" };
  return result?.request === request ? result.access : { kind: "checking" };
}

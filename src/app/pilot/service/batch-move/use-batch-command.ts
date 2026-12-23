"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BatchAction, BatchReceipt, BatchRequest } from "@/domains/custody/batch-move";
import { keepPendingBatch, readPendingBatch, settlePendingBatch } from "@/domains/custody/batch-move.recovery";
import type { CustodyScope } from "@/domains/custody/contract";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { useWorkspaceAccess, useWorkspaceAllowed } from "../workspace-access";
import { submitBatch } from "./batch-api";
import { otherWorkWaiting } from "./other-work";

/** `requests` is everything that was asked for and `receipts` what is confirmed. "paused": access was being checked again before the next one. "other": another kind of entry has no answer yet. */
export type BatchResult = { kind: "confirmed" | "review" | "rejected" | "refused" | "uncertain" | "blocked" | "paused" | "other";
  requests: readonly BatchRequest[]; receipts: BatchReceipt[] };
export type BatchCommand = ReturnType<typeof useBatchCommand>;

/**
 * Sends batch stock requests one after the other and stops at the first one that is not confirmed. `pending` is a
 * request whose answer never arrived: only sending the same one again can settle it, so nothing new is sent before that.
 * A refusal of the repeat (409) settles it too, as in the single stock commands. Its limit: a first send that is still
 * on its way at that moment could be recorded later, if stock returns to the expected count.
 */
export function useBatchCommand(action: BatchAction, actorUserId: string, input: CustodyScope, onRecorded?: () => void) {
  const { actorId, tenantId, venueId } = input;
  const scope = useMemo(() => ({ actorId, tenantId, venueId }), [actorId, tenantId, venueId]);
  const accessCurrent = useWorkspaceAccess(), allowed = useWorkspaceAllowed();
  const [pending, setPending] = useState<BatchRequest | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);
  const epoch = useRef(0), sending = useRef(false);
  const recorded = useRef(onRecorded);
  useEffect(() => { recorded.current = onRecorded; }, [onRecorded]);

  useEffect(() => {
    const read = () => {
      epoch.current++; sending.current = false; setBusy(false); setResult(null);
      try { setPending(readPendingBatch(action, actorUserId, scope)); setReady(true); } catch { setPending(null); setReady(false); }
    };
    const changed = (event: Event) => { if (!isPilotVisibilityCheck(event)) read(); };
    read();
    window.addEventListener("terroir:session-changed", changed);
    return () => { epoch.current++; window.removeEventListener("terroir:session-changed", changed); };
  }, [action, actorUserId, scope]);
  useEffect(() => {
    if (!busy) return;
    const stay = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", stay); window.addEventListener("beforeunload", stay);
    return () => { window.removeEventListener("terroir:workspace-navigation", stay); window.removeEventListener("beforeunload", stay); };
  }, [busy]);

  const run = useCallback(async (requests: readonly BatchRequest[], repeat: boolean): Promise<BatchResult | null> => {
    const generation = epoch.current, receipts: BatchReceipt[] = [];
    // Checking an unanswered request asks for nothing new and the server checks access itself, so it needs no fresh stock.
    const current = () => generation === epoch.current && (repeat || accessCurrent());
    if (sending.current || !requests.length || !current()) return null;
    let kind: BatchResult["kind"] = "confirmed", unanswered: BatchRequest | null = null;
    sending.current = true; setBusy(true); setResult(null);
    for (const request of requests) {
      if (!current()) { kind = "paused"; break; }
      if (!repeat && otherWorkWaiting(action, actorUserId, scope)) { kind = "other"; break; }
      try { keepPendingBatch(request); } catch { kind = "blocked"; break; }
      const outcome = await submitBatch(request);
      // The session changed meanwhile, and this screen offers the kept request again: it stays until that check settles it.
      if (generation !== epoch.current) return null;
      if (outcome.status === "uncertain" || outcome.status === "refused" && repeat) { kind = "uncertain"; unanswered = request; break; }
      settlePendingBatch(request);
      if (outcome.status !== "confirmed") { kind = outcome.status; break; }
      receipts.push(outcome.receipt);
    }
    if (generation !== epoch.current) return null;
    // Another tab may have left one too.
    if (!unanswered) { try { unanswered = readPendingBatch(action, actorUserId, scope); } catch { setReady(false); } }
    const next: BatchResult = { kind, requests, receipts };
    sending.current = false; setBusy(false); setPending(unanswered); setResult(next);
    // Stock on screen is behind after a record, and also when the server says it changed.
    if (receipts.length || kind === "review" || kind === "rejected") recorded.current?.();
    return next;
  }, [action, actorUserId, scope, accessCurrent]);

  return {
    pending, busy, result, locked: !ready || !allowed || busy || pending !== null, unreadable: !ready && !busy,
    send: (requests: readonly BatchRequest[]) => pending || !ready ? Promise.resolve(null) : run(requests, false),
    retry: () => pending ? run([pending], true) : Promise.resolve(null),
    dismiss: () => setResult(null),
  };
}

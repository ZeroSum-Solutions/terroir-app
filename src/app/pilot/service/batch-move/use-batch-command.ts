"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BatchAction, BatchReceipt, BatchRequest } from "@/domains/custody/batch-move";
import { batchKey, clearBatchRecord, isBatchKept, keepPendingBatch, readBatchRecord, settlePendingBatch, type BatchRecord } from "@/domains/custody/batch-move.recovery";
import type { CustodyScope } from "@/domains/custody/contract";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { takeStockTurn } from "@/domains/custody/stock-turn";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { useVenueAbility } from "../venue-access";
import { useWorkspaceAccess, useWorkspaceAllowed } from "../workspace-access";
import { submitBatch, type BatchOutcome } from "./batch-api";
import { otherWorkWaiting, type OtherWork } from "./other-work";

/**
 * Where a send ended. The server's answers: "confirmed", "review", "rejected", "refused", or "uncertain" for none.
 * Nothing sent: "blocked" (this device couldn't save it), "earlier" (one of the same kind has no answer), "other"
 * (another kind of entry has none), "paused" (access was being checked again), "busy" (another tab was sending),
 * "unsupported" (this browser can't keep tabs apart). "elsewhere": another tab has dealt with it. "cleared" or
 * "not-cleared": a person gave up on it here.
 */
export type BatchEnd = "confirmed" | "review" | "rejected" | "refused" | "uncertain" | "blocked" | "earlier" | "other" | "paused" | "busy" | "unsupported" | "elsewhere" | "cleared" | "not-cleared";
/** `requests` is everything that was asked for and `receipts` what is confirmed. `repeat`: it was a check of an unanswered request. */
export type BatchResult = { kind: BatchEnd; repeat: boolean; requests: readonly BatchRequest[]; receipts: BatchReceipt[]; why?: "denied" | "signed-out" | "other"; other?: OtherWork };
export type BatchCommand = ReturnType<typeof useBatchCommand>;
type Options = {
  /** Stock on screen, to tell which other work a new batch meets. Without it nothing new is sent. */
  stock?: StockWorkspace;
  /** Stock on screen is behind: something was recorded, or the server says it changed. */
  onRecorded?: () => void;
  /** Another tab dealt with the request that was waiting here, or it was cleared, so stock may be behind too. */
  onElsewhere?: () => void;
};
const EMPTY: BatchRecord = { pending: null, unreadable: [] };
const same = (a: BatchRecord, b: BatchRecord) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Sends batch stock requests one after the other and stops at the first one that is not confirmed. `pending` is a
 * request whose answer never arrived: only sending the same one again can settle it, so no other of its kind goes first.
 * A refusal of the repeat (409) settles it too, as in the single stock commands. Its limit: a first send that is still
 * on its way at that moment could be recorded later, if stock returns to the expected count. The screen says so.
 */
export function useBatchCommand(action: BatchAction, actorUserId: string, input: CustodyScope, options: Options = {}) {
  const { actorId, tenantId, venueId } = input;
  const scope = useMemo(() => ({ actorId, tenantId, venueId }), [actorId, tenantId, venueId]);
  const accessCurrent = useWorkspaceAccess(), allowed = useWorkspaceAllowed();
  const canCount = useVenueAbility(tenantId, venueId, "count").state !== "denied";
  const [record, setRecord] = useState<BatchRecord>(EMPTY), [storage, setStorage] = useState<"unread" | "ready" | "failed">("unread");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);
  /** The unanswered request whose repeat the server wouldn't take. Checking it again may never settle it. */
  const [refused, setRefused] = useState<string | null>(null);
  const epoch = useRef(0), sending = useRef(false), shown = useRef<BatchRecord>(EMPTY), latest = useRef({ ...options, canCount });
  useEffect(() => { latest.current = { ...options, canCount }; });

  const look = useCallback((): BatchRecord => {
    let next = EMPTY;
    try { next = readBatchRecord(action, actorUserId, scope); setStorage("ready"); } catch { setStorage("failed"); }
    shown.current = next; setRecord(next);
    return next;
  }, [action, actorUserId, scope]);
  useEffect(() => {
    const restart = () => { epoch.current++; sending.current = false; setBusy(false); setResult(null); setRefused(null); look(); };
    /** Another tab may have sent, settled or cleared one. A send of this tab looks again by itself when it ends. */
    const adopt = (reload: boolean) => {
      if (sending.current) return;
      const before = shown.current, next = look(), { pending } = before;
      if (same(before, next) || !pending) return;
      let gone = false;
      try { gone = !isBatchKept(pending); } catch { /* Said by `storage`. */ }
      if (!gone) return;
      setResult({ kind: "elsewhere", repeat: true, requests: [pending], receipts: [] });
      if (reload) latest.current.onElsewhere?.();
    };
    // Coming back to the tab already reloads stock.
    const changed = (event: Event) => { if (isPilotVisibilityCheck(event)) adopt(false); else restart(); };
    const stored = (event: StorageEvent) => { if (event.key === null || event.key.startsWith(batchKey(action, actorUserId, scope))) adopt(true); };
    restart();
    window.addEventListener("terroir:session-changed", changed); window.addEventListener("storage", stored);
    return () => { epoch.current++; window.removeEventListener("terroir:session-changed", changed); window.removeEventListener("storage", stored); };
  }, [action, actorUserId, scope, look]);
  useEffect(() => {
    if (!busy) return;
    const stay = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", stay); window.addEventListener("beforeunload", stay);
    return () => { window.removeEventListener("terroir:workspace-navigation", stay); window.removeEventListener("beforeunload", stay); };
  }, [busy]);

  /** Everything between looking at what this device keeps and the request leaving happens in one turn. */
  const start = useCallback(async (request: BatchRequest, repeat: boolean, current: () => boolean): Promise<{ answer: Promise<BatchOutcome> } | Pick<BatchResult, "kind" | "other">> => {
    const turn = await takeStockTurn(actorUserId, scope);
    try {
      if (!current()) return { kind: "paused" };
      if (turn.state === "busy") return { kind: "busy" };
      if (repeat) return isBatchKept(request) ? { answer: submitBatch(request) } : { kind: "elsewhere" };
      if (turn.state === "unsupported") return { kind: "unsupported" };
      const { stock, canCount } = latest.current, other = stock && otherWorkWaiting(request, stock, canCount);
      if (!stock || other) return { kind: "other", other: other ?? "batch" };
      keepPendingBatch(request);
      return { answer: submitBatch(request) };
    } catch (error) {
      return { kind: error instanceof Error && error.message === "batch_already_pending" ? "earlier" : "blocked" };
    } finally { turn.release(); }
  }, [actorUserId, scope]);
  const inTurn = useCallback(async <T,>(task: () => T): Promise<T> => {
    const turn = await takeStockTurn(actorUserId, scope);
    try { return task(); } finally { turn.release(); }
  }, [actorUserId, scope]);

  const run = useCallback(async (requests: readonly BatchRequest[], repeat: boolean): Promise<BatchResult | null> => {
    const generation = epoch.current, receipts: BatchReceipt[] = [];
    // Checking an unanswered request asks for nothing new and the server checks access itself, so it needs no fresh stock.
    const current = () => generation === epoch.current && (repeat || accessCurrent());
    if (sending.current || !requests.length || !current()) return null;
    let end: Pick<BatchResult, "kind" | "why" | "other"> = { kind: "confirmed" };
    sending.current = true; setBusy(true); setResult(null);
    for (const request of requests) {
      const started = await start(request, repeat, current);
      if ("kind" in started) { end = started; break; }
      const outcome = await started.answer;
      // The session changed meanwhile, and this screen offers the kept request again: it stays until that check settles it.
      if (generation !== epoch.current) return null;
      if (outcome.status === "uncertain") { end = { kind: "uncertain" }; break; }
      if (outcome.status === "refused" && repeat) { end = { kind: "refused", why: outcome.why }; if (outcome.why !== "signed-out") setRefused(request.operationKey); break; }
      await inTurn(() => settlePendingBatch(request));
      if (generation !== epoch.current) return null;
      if (outcome.status !== "confirmed") { end = { kind: outcome.status, why: outcome.status === "refused" ? outcome.why : undefined }; break; }
      receipts.push(outcome.receipt);
    }
    if (generation !== epoch.current) return null;
    const next: BatchResult = { ...end, repeat, requests, receipts };
    // Also takes over one that another tab left.
    sending.current = false; setBusy(false); look(); setResult(next);
    if (receipts.length || end.kind === "review" || end.kind === "rejected") latest.current.onRecorded?.();
    if (end.kind === "elsewhere") latest.current.onElsewhere?.();
    return next;
  }, [accessCurrent, start, inTurn, look]);

  const { pending, unreadable } = record, unread = storage === "failed" || unreadable.length > 0;
  const clearable = !busy && (pending ? refused === pending.operationKey : unreadable.length > 0);
  /** Only after the person said they looked at the stock. It removes what this screen shows and nothing else. */
  const clear = async () => {
    if (!clearable || sending.current) return;
    const generation = epoch.current, given = shown.current;
    sending.current = true; setBusy(true);
    const gone = await inTurn(() => clearBatchRecord(given.pending ? { request: given.pending } : { unreadable: given.unreadable }));
    if (generation !== epoch.current) return;
    sending.current = false; setBusy(false); setRefused(null); look();
    setResult({ kind: gone ? "cleared" : "not-cleared", repeat: false, requests: given.pending ? [given.pending] : [], receipts: [] });
    if (gone) latest.current.onElsewhere?.();
  };
  return {
    pending, busy, result, clearable, clear, locked: storage !== "ready" || !allowed || busy || pending !== null || unread, unreadable: unread,
    send: (requests: readonly BatchRequest[]) => pending || unread || storage !== "ready" ? Promise.resolve(null) : run(requests, false),
    retry: () => pending ? run([pending], true) : Promise.resolve(null),
    dismiss: () => setResult(null),
  };
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BatchAction, BatchReceipt, BatchRequest } from "@/domains/custody/batch-move";
import { batchKey, clearBatchRecord, isBatchKept, keepPendingBatch, markBatchRepeated, readBatchRecord, settlePendingBatch, settleRefusedBatch, type BatchRecord } from "@/domains/custody/batch-move.recovery";
import type { CustodyScope } from "@/domains/custody/contract";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { inStockTurn, takeFlight, takeStockTurn } from "@/domains/custody/stock-turn";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { useVenueAbility } from "../venue-access";
import { useWorkspaceAccess, useWorkspaceAllowed } from "../workspace-access";
import { submitBatch, type BatchOutcome } from "./batch-api";
import { otherWorkWaiting, type OtherWork } from "./other-work";

/**
 * Where a send ended. The server's answers: "confirmed", "review", "rejected", "refused", or "uncertain" for none.
 * Nothing sent: "blocked" (this device couldn't save it), "earlier" (one of the same kind has no answer), "other"
 * (another kind of entry has none), "paused" (access was being checked again), "busy" (another tab was sending),
 * "sending" (the same request is on its way right now), "unsupported" (this browser can't keep tabs apart).
 * "waiting": an answer came but couldn't be saved here. "elsewhere": another tab has dealt with it; "overtaken": it did
 * so while this one was sending. A person gave up on it here: "cleared", "not-cleared", "changed" (what is kept isn't
 * what they looked at) or "clear-busy" (another tab was sending).
 */
export type BatchEnd = "confirmed" | "review" | "rejected" | "refused" | "uncertain" | "blocked" | "earlier" | "other" | "paused" | "busy" | "sending" | "unsupported" | "waiting" | "elsewhere" | "overtaken" | "cleared" | "not-cleared" | "changed" | "clear-busy";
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
const EMPTY: BatchRecord = { pending: null, entries: [], unreadable: [] };
/** Names exactly what a person is shown, so nothing said about it outlives a change. */
const stampOf = ({ pending, entries, unreadable }: BatchRecord) => JSON.stringify(pending ? entries : unreadable);
const same = (a: BatchRecord, b: BatchRecord) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Sends batch stock requests one after the other and stops at the first one that is not confirmed. `pending` is a
 * request whose answer never arrived: only sending the same one again can settle it, so no other of its kind goes first.
 * A refusal settles a first send only if nobody sent it again meanwhile.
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
  /** Exactly the kept text whose repeat the server wouldn't take. Checking it again may never settle it. */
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
  const start = useCallback(async (request: BatchRequest, repeat: boolean, current: () => boolean): Promise<{ answer: Promise<BatchOutcome>; landed: () => void } | Pick<BatchResult, "kind" | "other">> => {
    const turn = await takeStockTurn(actorUserId, scope);
    let flight: Awaited<ReturnType<typeof takeFlight>> | null = null, left = false;
    try {
      if (turn.state === "busy") return { kind: current() ? "busy" : "paused" };
      flight = await takeFlight(`terroir:batch-flight:v1:${batchKey(action, actorUserId, scope)}:${request.operationKey}`);
      if (!current()) return { kind: "paused" };
      const go = () => { const answer = submitBatch(request); left = true; return { answer, landed: flight!.release }; };
      if (repeat) {
        if (!isBatchKept(request)) return { kind: "elsewhere" };
        if (flight.state === "busy") return { kind: "sending" };
        // Without the note, only holding the flight proves that no earlier send can still take this one's record away.
        return markBatchRepeated(request) || flight.state === "held" ? go() : { kind: "blocked" };
      }
      if (turn.state === "unsupported") return { kind: "unsupported" };
      const { stock, canCount } = latest.current, other = stock && otherWorkWaiting(request, stock, canCount);
      if (!stock || other) return { kind: "other", other: other ?? "batch" };
      keepPendingBatch(request);
      return go();
    } catch (error) {
      return { kind: error instanceof Error && error.message === "batch_already_pending" ? "earlier" : "blocked" };
    } finally { turn.release(); if (!left) flight?.release(); }
  }, [action, actorUserId, scope]);
  /** Saves an answer in the turn. Null once the session changed: the kept request then stays for this screen's own check. */
  const settle = useCallback(async (request: BatchRequest, repeat: boolean, outcome: BatchOutcome, current: () => boolean): Promise<Pick<BatchResult, "kind" | "why"> | null> => {
    const why = outcome.status === "refused" ? outcome.why : undefined;
    if (outcome.status === "uncertain" || outcome.status === "refused" && repeat) return { kind: outcome.status, why };
    const saved = await inStockTurn(actorUserId, scope, () => {
      if (!current()) return null;
      if (outcome.status === "confirmed") { settlePendingBatch(request); return "settled"; }
      return settleRefusedBatch(request, repeat);
    });
    if (!saved.held) return { kind: "waiting" };
    if (!saved.value) return null;
    // Sent again meanwhile, so this refusal is only about one of its sends: it still has no answer.
    return { kind: saved.value === "kept" ? "uncertain" : saved.value === "gone" ? "overtaken" : outcome.status, why };
  }, [actorUserId, scope]);

  const run = useCallback(async (requests: readonly BatchRequest[], repeat: boolean): Promise<BatchResult | null> => {
    const generation = epoch.current, receipts: BatchReceipt[] = [];
    // Checking an unanswered request asks for nothing new and the server checks access itself, so it needs no fresh stock.
    const current = () => generation === epoch.current && (repeat || accessCurrent());
    if (sending.current || !requests.length || !current()) return null;
    let end: Pick<BatchResult, "kind" | "why" | "other"> = { kind: "confirmed" };
    sending.current = true; setBusy(true); setResult(null); setRefused(null);
    let open: BatchRequest | null = null, changed = false;
    for (const request of requests) {
      const started = await start(request, repeat, current);
      if ("kind" in started) { end = started; break; }
      let outcome: BatchOutcome, ended: Awaited<ReturnType<typeof settle>>;
      try {
        outcome = await started.answer;
        ended = generation === epoch.current ? await settle(request, repeat, outcome, () => generation === epoch.current) : null;
      } finally { started.landed(); }
      // The session changed meanwhile, and this screen offers the kept request again: it stays until that check settles it.
      if (!ended || generation !== epoch.current) return null;
      changed = outcome.status === "confirmed";
      if (ended.kind !== "confirmed" || outcome.status !== "confirmed") {
        end = ended;
        if (ended.kind === "uncertain" || ended.kind === "waiting" || ended.kind === "refused" && repeat) open = request;
        break;
      }
      receipts.push(outcome.receipt);
    }
    if (generation !== epoch.current) return null;
    // Also takes over one that another tab left.
    sending.current = false; setBusy(false);
    const now = look();
    // Another tab may have settled it while this one waited: storage events are not looked at during a send.
    try { if (open && !isBatchKept(open)) end = { kind: "overtaken" }; } catch { /* Said by `storage`. */ }
    if (end.kind === "refused" && repeat && end.why !== "signed-out") setRefused(stampOf(now));
    const next: BatchResult = { ...end, repeat, requests, receipts };
    setResult(next);
    if (end.kind === "elsewhere" || end.kind === "overtaken") latest.current.onElsewhere?.();
    else if (changed || receipts.length || end.kind === "review" || end.kind === "rejected") latest.current.onRecorded?.();
    return next;
  }, [accessCurrent, start, settle, look]);

  const { pending, unreadable } = record, unread = storage === "failed" || unreadable.length > 0;
  const clearable = !busy && (pending ? refused === stampOf(record) : unreadable.length > 0);
  /** Only after the person said they looked at the stock. It removes exactly what was on the screen they pressed on, and nothing else. */
  const clear = async () => {
    if (!clearable || sending.current) return;
    const generation = epoch.current;
    sending.current = true; setBusy(true);
    const done = await inStockTurn(actorUserId, scope, () => generation === epoch.current ? clearBatchRecord(pending ? record.entries : unreadable) : null);
    if (generation !== epoch.current) return;
    const kind = !done.held ? "clear-busy" : done.value === "gone" ? "elsewhere" : done.value === "failed" ? "not-cleared" : done.value ?? "clear-busy";
    sending.current = false; setBusy(false); look();
    setResult({ kind, repeat: false, requests: pending ? [pending] : [], receipts: [] });
    if (kind === "cleared" || kind === "elsewhere") latest.current.onElsewhere?.();
  };
  return {
    pending, busy, result, clearable, clear, stamp: stampOf(record),
    /** Reads what is kept once more, for a screen about to start something else. */
    look,
    locked: storage !== "ready" || !allowed || busy || pending !== null || unread, unreadable: unread,
    send: (requests: readonly BatchRequest[]) => pending || unread || storage !== "ready" ? Promise.resolve(null) : run(requests, false),
    retry: () => pending ? run([pending], true) : Promise.resolve(null),
    dismiss: () => setResult(null),
  };
}

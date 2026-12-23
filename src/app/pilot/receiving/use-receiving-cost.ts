"use client";
import { NOTE } from "./receiving-notes";
import { useCallback, useEffect, useRef, useState } from "react";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { costDraftSchema, preparedCostSubmissionSchema, costFreeDraft, upgradeCostDraft, type CostDraft, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { parseReceiptCost, type CostCurrency } from "@/domains/pilot/receiving/cost";
import { receivingScopeSchema, type ReceivingDraft, type ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import type { PilotScopeView, ReceiptSubmission } from "./receiving-api";
import { CHANGED_ELSEWHERE, CostChangedElsewhere, DISCARD_UNFINISHED, finishCostDiscard, keepRecoveredPointer } from "./cost-discard";
import { clearCostPointer, CostAccessError, loadCostPermission, readCostPointer, readPrivateCost, writePrivateCost, type CostPointer } from "./cost-api";
type Verification = "checking" | "verified" | "unavailable" | "denied";
const partitionKey = (scope: ReceivingScope) => `${scope.actorUserId}:${scope.businessId}:${scope.venueId}`;
/** What the server holds once a save sent over `revision` is stored. */
const sentSave = (id: string, revision: number, draft: CostDraft) => ({ id, revision: revision + 1, draft: JSON.stringify(costDraftSchema.parse(draft)) });
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
export function useReceivingCost(scope: PilotScopeView | null, getDraft: () => ReceivingDraft | null, restore: (draft: ReceivingDraft) => void, legacyPending = false, onAccessLost: () => void = () => {}, releaseRow: (operationKey: string) => boolean | "stale" = () => false) {
  const actorUserId = scope?.actorUserId, businessId = scope?.businessId, venueId = scope?.venueId;
  const identity = actorUserId ? `${actorUserId}:${businessId}:${venueId}` : null;
  const [state, setState] = useState<{ identity: string | null; verification: Verification; checking: boolean; allowed: boolean; blocked: boolean; record: PrivateCostRecord | null; draft: CostDraft | null; notice: string | null; outstanding: number; retentionUncertain: boolean; boundPending: boolean; phase: "idle" | "preparing" | "recovering" | "abandoning" }>(
    { identity: null, verification: "checking", checking: true, allowed: false, blocked: false, record: null, draft: null, notice: null, outstanding: 0, retentionUncertain: false, boundPending: false, phase: "idle" });
  const generation = useRef(0), validation = useRef(0), authorization = useRef(gate());
  const current = useRef(state), restoreRef = useRef(restore), getDraftRef = useRef(getDraft), lostRef = useRef(onAccessLost), legacyRef = useRef(legacyPending), releaseRef = useRef(releaseRow);
  const initialRecoveryComplete = useRef(false), leftover = useRef<CostPointer | null>(null), elsewhere = useRef(false);
  /** The save this window sent last. Its answer can be lost while another window already shows it, and it is still this window's own. */
  const sent = useRef<{ id: string; revision: number; draft: string } | null>(null);
  const serial = useRef<Promise<unknown>>(Promise.resolve()), localVersion = useRef(0), savedVersion = useRef(0), recordId = useRef<string | null>(null);
  useEffect(() => { restoreRef.current = restore; getDraftRef.current = getDraft; lostRef.current = onAccessLost; legacyRef.current = legacyPending; releaseRef.current = releaseRow; });
  const update = useCallback((patch: Partial<typeof state>) => { current.current = { ...current.current, ...patch }; setState(current.current); }, []);
  const cancelIdentity = useCallback(() => { ++generation.current; ++validation.current; authorization.current.release(); authorization.current = gate(); }, []);
  const purge = useCallback(() => { cancelIdentity(); lostRef.current(); recordId.current = null; elsewhere.current = false; update({ identity: null, verification: "denied", checking: false, allowed: false, blocked: true, record: null, draft: null, notice: "Your access to costs changed.", outstanding: 0, retentionUncertain: false, boundPending: false, phase: "idle" }); }, [cancelIdentity, update]);
  /** Lets go of an abandoned record once its discard is finished on this device. Until then the record stays, so the person can finish it here. */
  const finishDiscard = useCallback((record: PrivateCostRecord, asked: CostPointer | null, notice: string | null = null) => {
    const outcome = finishCostDiscard(record, asked, key => releaseRef.current(key)), finished = outcome === "finished";
    // A copy without a cost may still be out under this key, so the reference stays until it is settled (see `settleLeftover`).
    leftover.current = finished ? readCostPointer(record.scope) : null;
    recordId.current = finished ? null : record.id; localVersion.current = 0; savedVersion.current = 0; elsewhere.current = outcome === "changed";
    update({ record: finished ? null : record, draft: outcome === "unfinished" ? record.draft : null, blocked: !finished, boundPending: false, retentionUncertain: !finished,
      notice: finished ? notice : outcome === "changed" ? CHANGED_ELSEWHERE : DISCARD_UNFINISHED });
    return finished;
  }, [update]);
  const suspendAccess = useCallback(() => {
    ++validation.current;
    if (current.current.verification === "verified") authorization.current = gate();
    const interrupted = current.current.phase !== "idle";
    update({ verification: "checking", checking: true, phase: "idle", blocked: current.current.blocked || interrupted,
      retentionUncertain: current.current.retentionUncertain || interrupted, notice: null });
  }, [update]);
  useEffect(() => {
    const listener = (event: Event) => { if (isPilotVisibilityCheck(event)) suspendAccess(); else purge(); };
    window.addEventListener("terroir:session-changed", listener); return () => window.removeEventListener("terroir:session-changed", listener);
  }, [purge, suspendAccess]);
  useEffect(() => {
    cancelIdentity(); const token = generation.current, epoch = validation.current;
    initialRecoveryComplete.current = false; elsewhere.current = false; serial.current = Promise.resolve(); localVersion.current = 0; savedVersion.current = 0; recordId.current = null;
    void Promise.resolve().then(async () => {
      if (token !== generation.current || epoch !== validation.current) return;
      update({ identity, verification: "checking", checking: true, allowed: false, blocked: false, record: null, draft: null, notice: null, outstanding: 0, retentionUncertain: false, boundPending: false, phase: "idle" });
      if (!identity || !actorUserId || !businessId || !venueId) return;
      try {
        const partition = receivingScopeSchema.parse({ actorUserId, businessId, venueId });
        const allowed = await loadCostPermission(partition); if (token !== generation.current || epoch !== validation.current) return;
        const pointer = readCostPointer(partition);
        if (!allowed) { initialRecoveryComplete.current = true; lostRef.current(); update({ verification: "denied", checking: false, allowed: false, blocked: pointer !== null, notice: pointer ? "A receipt with a cost is waiting here. You need access to costs before it can be finished." : null }); return; }
        const record = await readPrivateCost(partition, pointer?.id); if (token !== generation.current || epoch !== validation.current) return;
        if (pointer && !record) throw new Error("cost_record_missing");
        if (record && record.state !== "abandoned") {
          if (legacyRef.current || !await keepRecoveredPointer(record, pointer)) throw new Error("cost_recovery_conflict");
          if (token !== generation.current || epoch !== validation.current) return;
          recordId.current = record.id; restoreRef.current(costFreeDraft(record.draft));
          update({ verification: "verified", checking: false, allowed: true, record, draft: record.draft, boundPending: record.state !== "draft", notice: NOTE.costBack });
        } else {
          update({ verification: "verified", checking: false, allowed: true }); if (record) finishDiscard(record, pointer);
        }
        initialRecoveryComplete.current = true; authorization.current.release();
      } catch (error) {
        if (token !== generation.current || epoch !== validation.current) return;
        elsewhere.current = error instanceof CostChangedElsewhere; lostRef.current(); update({ verification: error instanceof CostAccessError ? "denied" : "unavailable", checking: false, allowed: false, blocked: true, record: null, draft: null, notice: error instanceof CostChangedElsewhere ? CHANGED_ELSEWHERE : "We couldn’t check for a receipt with a cost. Check your access before continuing." });
      }
    });
    return cancelIdentity;
  }, [identity, actorUserId, businessId, venueId, update, cancelIdentity, finishDiscard]);
  // Revalidate authorization without awaiting the parked save queue or reading an
  // older server draft over newer memory. The parent first verifies fresh context.
  async function verifyAccess(partition: ReceivingScope) {
    const token = generation.current, epoch = ++validation.current;
    const matches = () => token === generation.current && epoch === validation.current && current.current.identity === partitionKey(partition);
    try {
      const allowed = await loadCostPermission(partition); if (!matches()) return false;
      if (!allowed) {
        if (!current.current.draft && !current.current.record && !current.current.boundPending && !readCostPointer(partition)) { initialRecoveryComplete.current = true; lostRef.current(); update({ verification: "denied", checking: false, allowed: false, blocked: false }); authorization.current.release(); return true; }
        purge(); return false;
      }
      if (!initialRecoveryComplete.current && !current.current.draft && !current.current.record) {
        const pointer = readCostPointer(partition), recovered = await readPrivateCost(partition, pointer?.id); if (!matches()) return false;
        if (pointer && !recovered) throw new Error("cost_record_missing");
        if (recovered && recovered.state !== "abandoned") {
          if (legacyRef.current || !await keepRecoveredPointer(recovered, pointer)) throw new Error("cost_recovery_conflict");
          if (!matches()) return false;
          recordId.current = recovered.id; restoreRef.current(costFreeDraft(recovered.draft));
          update({ record: recovered, draft: recovered.draft, boundPending: recovered.state !== "draft" });
        } else if (recovered) finishDiscard(recovered, pointer);
        initialRecoveryComplete.current = true;
      }
      update({ verification: "verified", checking: false, allowed: true, notice: !current.current.blocked ? null : elsewhere.current ? CHANGED_ELSEWHERE : current.current.record?.state !== "abandoned" ? "The latest cost isn’t kept yet. Try keeping it again." : current.current.draft ? DISCARD_UNFINISHED : CHANGED_ELSEWHERE });
      authorization.current.release(); return true;
    } catch (error) {
      if (!matches()) return false;
      if (error instanceof CostAccessError) purge();
      else update({ verification: "unavailable", checking: false, notice: "We can’t check your access right now, so costs stay hidden." });
      return false;
    }
  }
  function unavailableAccess() { update({ verification: "unavailable", checking: false, notice: "We can’t check your access right now, so costs stay hidden." }); }
  const canExposePrivate = state.identity === identity && identity !== null && state.verification === "verified" && state.allowed;
  const live = canExposePrivate ? state : { ...state, allowed: false, checking: state.verification === "checking", record: null, draft: null, blocked: true };
  function fail(error: unknown, token: number, epoch?: number) {
    if (token !== generation.current || epoch !== undefined && epoch !== validation.current) return;
    if (error instanceof CostAccessError) purge();
    // Once another window moved on, nothing here can be kept, so this window offers no way to try again and keeps saying to reload.
    else if (error instanceof CostChangedElsewhere || elsewhere.current) { elsewhere.current = true; update({ blocked: true, retentionUncertain: true, draft: null, notice: CHANGED_ELSEWHERE }); }
    else update({ blocked: true, retentionUncertain: true, notice: current.current.record?.state === "abandoned" ? DISCARD_UNFINISHED : "The latest cost is only on this page. Keep it open and try keeping the cost again." });
  }
  function settle(token: number) {
    if (token !== generation.current) return;
    const outstanding = Math.max(0, current.current.outstanding - 1);
    update({ outstanding, retentionUncertain: current.current.blocked || outstanding > 0 || current.current.phase !== "idle" || savedVersion.current !== localVersion.current });
  }
  function enqueue(draft: CostDraft, intentCheck: () => void = () => {}) {
    const token = generation.current, version = ++localVersion.current, partition = draft.scope;
    const id = recordId.current ??= current.current.record?.id ?? crypto.randomUUID();
    const valid = () => token === generation.current && current.current.identity === partitionKey(partition) && recordId.current === id;
    update({ outstanding: current.current.outstanding + 1, retentionUncertain: true });
    const request = serial.current.then(async () => {
      if (!valid()) throw new Error("cost_identity_changed"); intentCheck();
      await authorization.current.promise; if (!valid()) throw new Error("cost_identity_changed"); intentCheck();
      if (current.current.blocked || current.current.verification !== "verified") throw new Error("cost_retention_unresolved");
      const existing = current.current.record;
      if (existing && (existing.id !== id || existing.state !== "draft")) throw new Error("cost_pending_immutable");
      const believed = existing ? { id: existing.id, revision: existing.revision } : null;
      sent.current = sentSave(id, existing?.revision ?? 0, draft); const record = await writePrivateCost(partition, { action: "save", id, expectedRevision: existing?.revision ?? 0, draft });
      if (!valid()) throw new Error("cost_identity_changed"); intentCheck();
      await authorization.current.promise; if (!valid()) throw new Error("cost_identity_changed"); intentCheck();
      if (!await keepRecoveredPointer(record, believed)) throw new Error("cost_pointer_unavailable");
      if (!valid()) throw new Error("cost_identity_changed");
      savedVersion.current = version; update({ record }); return record;
    });
    serial.current = request.catch(error => { fail(error, token); }).finally(() => settle(token)); return request;
  }
  function capture(operationKey = current.current.draft?.attempt?.operationKey) {
    const token = generation.current, epoch = validation.current, partition = current.current.draft?.scope, id = recordId.current;
    const valid = () => token === generation.current && epoch === validation.current && partition !== undefined && id !== null
      && current.current.identity === partitionKey(partition) && recordId.current === id && current.current.verification === "verified"
      && current.current.draft?.attempt?.operationKey === operationKey;
    const check = () => { if (!valid()) throw new Error("cost_intent_cancelled"); };
    check(); return { token, epoch, partition: partition!, id: id!, check, valid, sameLifetime: () => token === generation.current && epoch === validation.current && current.current.identity === partitionKey(partition!) };
  }
  function canLeave() {
    const value = current.current;
    if (value.outstanding || value.retentionUncertain || value.phase !== "idle" || value.verification !== "verified" && (value.draft || value.boundPending)) {
      update({ notice: elsewhere.current ? CHANGED_ELSEWHERE : value.record?.state !== "abandoned" ? "Keep this page open until the latest cost is kept." : value.draft ? DISCARD_UNFINISHED : CHANGED_ELSEWHERE }); return false;
    } return true;
  }
  useEffect(() => {
    const blocked = () => { const v = current.current; return Boolean(v.outstanding || v.retentionUncertain || v.phase !== "idle" || v.verification !== "verified" && (v.draft || v.boundPending)); };
    const guard = (event: Event) => { if (blocked()) event.preventDefault(); };
    const unload = (event: BeforeUnloadEvent) => { if (blocked()) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("terroir:workspace-navigation", guard); window.addEventListener("beforeunload", unload);
    return () => { window.removeEventListener("terroir:workspace-navigation", guard); window.removeEventListener("beforeunload", unload); };
  }, []);
  function edit(patch: Partial<Pick<CostDraft, "costAmount" | "costCurrency" | "costConfirmed">>) {
    const latest = current.current;
    if (latest.identity !== identity || latest.verification !== "verified" || !latest.allowed || latest.blocked || !latest.draft || latest.record?.state !== "draft" || latest.phase !== "idle") return;
    const draft = { ...latest.draft, ...patch, costConfirmed: patch.costConfirmed ?? false }; update({ draft }); void enqueue(draft).catch(() => {});
  }
  function syncBase(base: ReceivingDraft) {
    const saved = current.current;
    // The very first save may still be out: its answer brings the record, so a change made meanwhile is queued behind it.
    const firstSaveOut = !saved.record && saved.outstanding > 0;
    if (!saved.allowed || saved.verification !== "verified" || !saved.draft || (saved.record?.state !== "draft" && !firstSaveOut) || saved.identity !== identity || saved.phase !== "idle") return;
    const draft = { ...saved.draft, ...base, version: 2 as const, costConfirmed: false }; update({ draft }); void enqueue(draft).catch(() => {});
  }
  async function enable() {
    const base = getDraftRef.current();
    if (current.current.verification !== "verified" || current.current.identity !== identity || !base || legacyPending || !live.allowed || live.checking || current.current.record || current.current.draft || live.blocked || current.current.phase !== "idle") return;
    const draft = upgradeCostDraft(base); update({ draft }); await enqueue(draft).catch(() => {});
  }
  async function prepare(submission: ReceiptSubmission) {
    if (current.current.verification !== "verified" || current.current.identity !== identity || !scope || !live.allowed || live.checking || live.blocked || current.current.phase !== "idle") throw new Error("cost_not_ready");
    const intent = capture(submission.operationKey); update({ phase: "preparing", retentionUncertain: true });
    try {
      const allowed = await loadCostPermission(intent.partition); intent.check(); if (!allowed) throw new CostAccessError();
      await serial.current; intent.check();
      const value = current.current;
      if (value.blocked || !value.record || value.record.id !== intent.id || !value.draft) throw new Error("cost_not_retained");
      const wire = { ...submission, expectedActorUserId: intent.partition.actorUserId, cost: parseReceiptCost(value.draft.costAmount, value.draft.costCurrency) }; delete wire.costRecord;
      const expectedSubmission = preparedCostSubmissionSchema.parse(wire);
      if (value.record.state === "prepared" || value.record.state === "recorded") {
        if (JSON.stringify(value.record.submission) !== JSON.stringify(expectedSubmission)) throw new Error("cost_request_changed");
        return value.record;
      }
      if (!value.draft.costConfirmed) throw new Error("cost_review_required");
      const normalized = { ...value.draft, costAmount: value.draft.costAmount.trim(), sourceRef: submission.sourceRef };
      update({ draft: normalized }); const record = await enqueue(normalized, intent.check); intent.check(); await serial.current; intent.check();
      const request = serial.current.then(() => {
        intent.check(); if (current.current.record?.id !== intent.id || current.current.blocked) throw new Error("cost_intent_cancelled");
        update({ boundPending: true });
        return writePrivateCost(intent.partition, { action: "prepare", id: intent.id, expectedRevision: record.revision,
          submission: expectedSubmission });
      });
      serial.current = request.catch(error => { fail(error, intent.token, intent.epoch); });
      const prepared = await request; intent.check();
      if (!["prepared", "recorded"].includes(prepared.state) || JSON.stringify(prepared.submission) !== JSON.stringify(expectedSubmission) || JSON.stringify(prepared.draft) !== JSON.stringify(costDraftSchema.parse(normalized))) throw new Error("cost_request_changed");
      if (!await keepRecoveredPointer(prepared, { id: intent.id, revision: record.revision })) throw new Error("cost_pointer_unavailable");
      update({ record: prepared, draft: prepared.draft }); return prepared;
    } catch (error) { fail(error, intent.token, intent.epoch); throw new Error("cost_prepare_unavailable"); }
    finally { if (intent.sameLifetime()) update({ phase: "idle", retentionUncertain: current.current.blocked || current.current.outstanding > 0 || savedVersion.current !== localVersion.current }); }
  }
  async function retryRetention() {
    if (current.current.verification !== "verified" || current.current.identity !== identity || !scope || !live.allowed || !current.current.draft || current.current.phase !== "idle") return false;
    const intent = capture(), desired = current.current.draft!; update({ phase: "recovering", retentionUncertain: true });
    try {
      await serial.current; intent.check();
      const allowed = await loadCostPermission(intent.partition); intent.check(); if (!allowed) throw new CostAccessError();
      const asked = readCostPointer(intent.partition); if (asked && asked.id !== intent.id) throw new CostChangedElsewhere();
      const remote = await readPrivateCost(intent.partition, intent.id); intent.check();
      if (remote?.state === "abandoned") return finishDiscard(remote, asked, NOTE.costDiscarded);
      if (remote && remote.state !== "draft") {
        if (JSON.stringify(remote.draft) !== JSON.stringify(desired)) throw new Error("cost_prepared_review_conflict");
        if (!await keepRecoveredPointer(remote, asked)) throw new Error("cost_pointer_unavailable"); update({ record: remote, draft: remote.draft, blocked: false, boundPending: true, notice: NOTE.sendingBack });
        savedVersion.current = localVersion.current; return true;
      }
      // Another window kept a newer state of this cost: this window's older one is not written over it.
      const own = remote && sent.current?.id === remote.id && sent.current.revision === remote.revision && sent.current.draft === JSON.stringify(remote.draft);
      if (remote && !own && remote.revision !== (current.current.record?.revision ?? 0) && asked?.revision === remote.revision && JSON.stringify(remote.draft) !== JSON.stringify(desired)) throw new CostChangedElsewhere();
      intent.check(); sent.current = sentSave(intent.id, remote?.revision ?? 0, desired); const retained = await writePrivateCost(intent.partition, { action: "save", id: intent.id, expectedRevision: remote?.revision ?? 0, draft: desired }); intent.check();
      if (!await keepRecoveredPointer(retained, asked)) throw new Error("cost_pointer_unavailable");
      savedVersion.current = localVersion.current; update({ record: retained, draft: desired, blocked: false, boundPending: false, notice: NOTE.costKept }); return true;
    } catch (error) { fail(error, intent.token, intent.epoch); return false; }
    finally { if (intent.sameLifetime()) update({ phase: "idle", retentionUncertain: current.current.blocked || current.current.outstanding > 0 || savedVersion.current !== localVersion.current }); }
  }
  async function abandon() {
    if (current.current.verification !== "verified" || current.current.identity !== identity || !scope || !live.allowed || live.checking || live.blocked || current.current.phase !== "idle") return false;
    const intent = capture(); update({ phase: "abandoning", retentionUncertain: true });
    try {
      await serial.current; intent.check();
      const allowed = await loadCostPermission(intent.partition); intent.check(); if (!allowed) throw new CostAccessError();
      const record = current.current.record;
      if (!record || record.id !== intent.id || (record.state !== "draft" && record.state !== "prepared") || current.current.blocked) throw new Error("cost_attempt_frozen");
      const asked = readCostPointer(intent.partition); if (asked?.id !== record.id) throw new CostChangedElsewhere();
      const abandoned = await writePrivateCost(intent.partition, { action: "abandon", id: intent.id, expectedRevision: record.revision }); intent.check();
      return finishDiscard(abandoned, asked);
    } catch (error) { fail(error, intent.token, intent.epoch); return false; }
    finally { if (intent.sameLifetime()) update({ phase: "idle", retentionUncertain: current.current.blocked || current.current.outstanding > 0 || savedVersion.current !== localVersion.current }); }
  }
  /** Lets go of the reference to a discarded cost once the copy sent without it is settled. A reference that moved on is not touched. False when it couldn't be removed: it then stays, to be removed the next time. */
  function settleLeftover() {
    const left = leftover.current; if (!left || !scope) return true;
    const partition = receivingScopeSchema.parse(scopeIdentity(scope));
    try { const now = readCostPointer(partition); if (now?.id !== left.id || now.revision !== left.revision) { leftover.current = null; return true; } } catch { return false; }
    if (!clearCostPointer(partition, left)) return false;
    leftover.current = null; return true;
  }
  function complete(expected: PrivateCostRecord) {
    if (!canExposePrivate || current.current.verification !== "verified" || current.current.identity !== partitionKey(expected.scope) || current.current.record?.id !== expected.id || current.current.record?.revision !== expected.revision) return false;
    if (!clearCostPointer(receivingScopeSchema.parse(scopeIdentity(scope!)), expected)) { update({ blocked: true }); return false; }
    recordId.current = null; localVersion.current = 0; savedVersion.current = 0; update({ record: null, draft: null, boundPending: false, notice: null }); return true;
  }
  return { ...live, canExposePrivate, costFreeAllowed: state.identity === identity && state.verification === "denied" && !state.blocked && !state.draft && !state.record && !state.boundPending, accessStatus: () => current.current.verification, canDispatchRecord: (expected: PrivateCostRecord) => current.current.verification === "verified" && current.current.allowed && current.current.identity === partitionKey(expected.scope) && current.current.record?.id === expected.id && current.current.record?.revision === expected.revision, hasBoundPending: state.boundPending || state.record?.state === "prepared" || state.record?.state === "recorded", suspendAccess, verifyAccess, unavailableAccess, purgeAccess: purge,
    enable, edit, syncBase, prepare, complete, settleLeftover, abandon, retryRetention, canLeave, setAmount: (costAmount: string) => edit({ costAmount }), setCurrency: (costCurrency: CostCurrency) => edit({ costCurrency }), setConfirmed: (costConfirmed: boolean) => edit({ costConfirmed }) };
}
function scopeIdentity(scope: PilotScopeView) { return { actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }; }

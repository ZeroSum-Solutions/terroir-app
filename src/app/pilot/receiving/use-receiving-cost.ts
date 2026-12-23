"use client";
import { NOTE } from "./receiving-notes";
import { useCallback, useEffect, useRef, useState } from "react";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { costDraftSchema, preparedCostSubmissionSchema, costFreeDraft, upgradeCostDraft, type CostDraft, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { parseReceiptCost, type CostCurrency } from "@/domains/pilot/receiving/cost";
import { receivingScopeSchema, type ReceivingDraft, type ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import type { PilotScopeView, ReceiptSubmission } from "./receiving-api";
import { clearCostPointer, CostAccessError, CostCurrencyError, loadCostPermission, readCostPointer, readPrivateCost, saveCostPointer, writePrivateCost } from "./cost-api";
type Verification = "checking" | "verified" | "unavailable" | "denied";
const partitionKey = (scope: ReceivingScope) => `${scope.actorUserId}:${scope.businessId}:${scope.venueId}`;
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
export function useReceivingCost(scope: PilotScopeView | null, getDraft: () => ReceivingDraft | null, restore: (draft: ReceivingDraft) => void, legacyPending = false, onAccessLost: () => void = () => {},
  /** Opens the row of a discarded cost for a new confirmation. False when the browser didn't keep that. */
  onAbandoned: (operationKey: string) => boolean = () => true) {
  const actorUserId = scope?.actorUserId, businessId = scope?.businessId, venueId = scope?.venueId;
  const identity = actorUserId ? `${actorUserId}:${businessId}:${venueId}` : null;
  const [state, setState] = useState<{ identity: string | null; verification: Verification; checking: boolean; allowed: boolean; blocked: boolean; record: PrivateCostRecord | null; draft: CostDraft | null; notice: string | null; outstanding: number; retentionUncertain: boolean; boundPending: boolean; phase: "idle" | "preparing" | "recovering" | "abandoning" }>(
    { identity: null, verification: "checking", checking: true, allowed: false, blocked: false, record: null, draft: null, notice: null, outstanding: 0, retentionUncertain: false, boundPending: false, phase: "idle" });
  const generation = useRef(0), validation = useRef(0), authorization = useRef(gate());
  const current = useRef(state), restoreRef = useRef(restore), getDraftRef = useRef(getDraft), lostRef = useRef(onAccessLost), legacyRef = useRef(legacyPending), abandonedRef = useRef(onAbandoned);
  const initialRecoveryComplete = useRef(false);
  const serial = useRef<Promise<unknown>>(Promise.resolve()), localVersion = useRef(0), savedVersion = useRef(0), recordId = useRef<string | null>(null);
  useEffect(() => { restoreRef.current = restore; getDraftRef.current = getDraft; lostRef.current = onAccessLost; legacyRef.current = legacyPending; abandonedRef.current = onAbandoned; });
  const update = useCallback((patch: Partial<typeof state>) => { current.current = { ...current.current, ...patch }; setState(current.current); }, []);
  /** The only way on from a discarded cost, however that became known. Its row is opened first: until that is kept, the pointer stays
   * for a later try, here or after loading the page again, and nothing can be sent. */
  const finishAbandoned = useCallback((record: PrivateCostRecord, operationKey = record.draft.attempt?.operationKey) => {
    update({ record, blocked: true, boundPending: true });
    if (operationKey && !abandonedRef.current(operationKey)) throw new Error("cost_row_not_reopened");
    const pointer = readCostPointer(record.scope);
    if (pointer?.id === record.id && !clearCostPointer(record.scope, pointer)) throw new Error("cost_pointer_unavailable");
    recordId.current = null; localVersion.current = 0; savedVersion.current = 0;
    update({ record: null, draft: null, blocked: false, boundPending: false, notice: NOTE.costDiscarded });
  }, [update]);
  const cancelIdentity = useCallback(() => { ++generation.current; ++validation.current; authorization.current.release(); authorization.current = gate(); }, []);
  const purge = useCallback(() => { cancelIdentity(); lostRef.current(); recordId.current = null; update({ identity: null, verification: "denied", checking: false, allowed: false, blocked: true, record: null, draft: null, notice: "Your access to costs changed.", outstanding: 0, retentionUncertain: false, boundPending: false, phase: "idle" }); }, [cancelIdentity, update]);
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
    initialRecoveryComplete.current = false; serial.current = Promise.resolve(); localVersion.current = 0; savedVersion.current = 0; recordId.current = null;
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
          if (legacyRef.current || !saveCostPointer(record)) throw new Error("cost_recovery_conflict");
          recordId.current = record.id; restoreRef.current(costFreeDraft(record.draft));
          update({ verification: "verified", checking: false, allowed: true, record, draft: record.draft, boundPending: record.state !== "draft", notice: NOTE.costBack });
        } else {
          if (record) finishAbandoned(record);
          update({ verification: "verified", checking: false, allowed: true });
        }
        initialRecoveryComplete.current = true; authorization.current.release();
      } catch (error) {
        if (token !== generation.current || epoch !== validation.current) return;
        lostRef.current(); update({ verification: error instanceof CostAccessError ? "denied" : "unavailable", checking: false, allowed: false, blocked: true, record: null, draft: null, notice: "We couldn’t check for a receipt with a cost. Check your access before continuing." });
      }
    });
    return cancelIdentity;
  }, [identity, actorUserId, businessId, venueId, update, cancelIdentity, finishAbandoned]);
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
          if (legacyRef.current || !saveCostPointer(recovered)) throw new Error("cost_recovery_conflict");
          recordId.current = recovered.id; restoreRef.current(costFreeDraft(recovered.draft));
          update({ record: recovered, draft: recovered.draft, boundPending: recovered.state !== "draft" });
        } else if (recovered) finishAbandoned(recovered);
        initialRecoveryComplete.current = true;
      }
      update({ verification: "verified", checking: false, allowed: true, notice: current.current.blocked ? "The latest cost isn’t kept yet. Try keeping it again." : null });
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
    // Nothing was made ready, and the typed cost is kept as it was, so it can be corrected right away.
    else if (error instanceof CostCurrencyError) update({ boundPending: false, notice: null });
    else update({ blocked: true, retentionUncertain: true, notice: "The latest cost is only on this page. Keep it open and try keeping the cost again." });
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
      const record = await writePrivateCost(partition, { action: "save", id, expectedRevision: existing?.revision ?? 0, draft });
      if (!valid()) throw new Error("cost_identity_changed"); intentCheck();
      await authorization.current.promise; if (!valid()) throw new Error("cost_identity_changed"); intentCheck();
      if (!saveCostPointer(record)) throw new Error("cost_pointer_unavailable");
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
      update({ notice: "Keep this page open until the latest cost is kept." }); return false;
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
    if (!saved.allowed || saved.verification !== "verified" || !saved.draft || saved.record?.state !== "draft" || saved.identity !== identity || saved.phase !== "idle") return;
    const draft = { ...saved.draft, ...base, version: 2 as const, costConfirmed: false }; update({ draft }); void enqueue(draft).catch(() => {});
  }
  /** `currency` is the venue's own, or the one a person chose; see StartCost. */
  async function enable(currency: CostCurrency) {
    const base = getDraftRef.current();
    if (current.current.verification !== "verified" || current.current.identity !== identity || !base || legacyPending || !live.allowed || live.checking || current.current.record || current.current.draft || live.blocked || current.current.phase !== "idle") return;
    const draft = upgradeCostDraft(base, currency); update({ draft }); await enqueue(draft).catch(() => {});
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
      if (!saveCostPointer(prepared)) throw new Error("cost_pointer_unavailable");
      update({ record: prepared, draft: prepared.draft }); return prepared;
    } catch (error) { fail(error, intent.token, intent.epoch); throw error instanceof CostCurrencyError ? error : new Error("cost_prepare_unavailable"); }
    finally { if (intent.sameLifetime()) update({ phase: "idle", retentionUncertain: current.current.blocked || current.current.outstanding > 0 || savedVersion.current !== localVersion.current }); }
  }
  async function retryRetention() {
    if (current.current.verification !== "verified" || current.current.identity !== identity || !scope || !live.allowed || !current.current.draft || current.current.phase !== "idle") return false;
    const intent = capture(), desired = current.current.draft!; update({ phase: "recovering", retentionUncertain: true });
    try {
      await serial.current; intent.check();
      const allowed = await loadCostPermission(intent.partition); intent.check(); if (!allowed) throw new CostAccessError();
      const remote = await readPrivateCost(intent.partition, intent.id); intent.check();
      // Whatever was typed since, a discarded cost takes no more changes.
      if (remote?.state === "abandoned") { finishAbandoned(remote, desired.attempt?.operationKey); return true; }
      if (remote && remote.state !== "draft") {
        if (JSON.stringify(remote.draft) !== JSON.stringify(desired)) throw new Error("cost_prepared_review_conflict");
        if (!saveCostPointer(remote)) throw new Error("cost_pointer_unavailable"); update({ record: remote, draft: remote.draft, blocked: false, boundPending: true, notice: NOTE.sendingBack });
        savedVersion.current = localVersion.current; return true;
      }
      intent.check(); const retained = await writePrivateCost(intent.partition, { action: "save", id: intent.id, expectedRevision: remote?.revision ?? 0, draft: desired }); intent.check();
      if (!saveCostPointer(retained)) throw new Error("cost_pointer_unavailable");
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
      intent.check(); const gone = await writePrivateCost(intent.partition, { action: "abandon", id: intent.id, expectedRevision: record.revision }); intent.check();
      finishAbandoned(gone); return true;
    } catch (error) { fail(error, intent.token, intent.epoch); return false; }
    finally { if (intent.sameLifetime()) update({ phase: "idle", retentionUncertain: current.current.blocked || current.current.outstanding > 0 || savedVersion.current !== localVersion.current }); }
  }
  function complete(expected: PrivateCostRecord) {
    if (!canExposePrivate || current.current.verification !== "verified" || current.current.identity !== partitionKey(expected.scope) || current.current.record?.id !== expected.id || current.current.record?.revision !== expected.revision) return false;
    if (!clearCostPointer(receivingScopeSchema.parse(scopeIdentity(scope!)), expected)) { update({ blocked: true }); return false; }
    recordId.current = null; localVersion.current = 0; savedVersion.current = 0; update({ record: null, draft: null, boundPending: false, notice: null }); return true;
  }
  return { ...live, scope: scope ? scopeIdentity(scope) : null, canExposePrivate, costFreeAllowed: state.identity === identity && state.verification === "denied" && !state.blocked && !state.draft && !state.record && !state.boundPending, accessStatus: () => current.current.verification,
    /** True when a discard didn't finish but the screen already says why: access is gone, or its row couldn't be opened. */
    discardExplained: () => current.current.verification === "denied" || current.current.record?.state === "abandoned", canDispatchRecord: (expected: PrivateCostRecord) => current.current.verification === "verified" && current.current.allowed && current.current.identity === partitionKey(expected.scope) && current.current.record?.id === expected.id && current.current.record?.revision === expected.revision, hasBoundPending: state.boundPending || state.record?.state === "prepared" || state.record?.state === "recorded", suspendAccess, verifyAccess, unavailableAccess, purgeAccess: purge,
    enable, edit, syncBase, prepare, complete, abandon, retryRetention, canLeave, setAmount: (costAmount: string) => edit({ costAmount }), setCurrency: (costCurrency: CostCurrency) => edit({ costCurrency }), setConfirmed: (costConfirmed: boolean) => edit({ costConfirmed }) };
}
function scopeIdentity(scope: PilotScopeView) { return { actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }; }

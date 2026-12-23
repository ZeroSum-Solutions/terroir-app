"use client";
import { NOTE } from "./receiving-notes";
import { useCallback, useEffect, useRef, useState } from "react";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { costDraftSchema, preparedCostSubmissionSchema, costFreeDraft, upgradeCostDraft, type CostDraft, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { parseReceiptCost, type CostCurrency } from "@/domains/pilot/receiving/cost";
import { receivingScopeSchema, type ReceivingDraft, type ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import type { PilotScopeView, ReceiptSubmission } from "./receiving-api";
import { costFits, hasUnsavedPrice, isForOtherReceipt, isSameReceipt, readRemote, rebaseCost, recoveredCost, STRAY, typedPriceDropped, type StrayCost } from "./cost-retention";
import { isFinishedReceipt, waitingCostRecord } from "@/domains/pilot/receiving/delivery-storage";
import { clearCostPointer, dropCostPointer, CostAccessError, loadCostPermission, readCostPointer, readPrivateCost, saveCostPointer, writePrivateCost } from "./cost-api";
const UNSAVED = "The cost you typed is only on this page. Tick that it is right, or discard it, before you leave.";
const ASIDE = "A cost you were entering comes back once the receipt that is waiting for an answer is settled.";
type Verification = "checking" | "verified" | "unavailable" | "denied";
const partitionKey = (scope: ReceivingScope) => `${scope.actorUserId}:${scope.businessId}:${scope.venueId}`;
/** A price that is ticked but not kept is said in its own words: it is waiting, not forgotten. */
const onlyTyped = (cost: { draft: CostDraft | null; record: PrivateCostRecord | null }) => cost.draft?.costConfirmed === false && hasUnsavedPrice(cost.draft, cost.record);
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
export function useReceivingCost(scope: PilotScopeView | null, getDraft: () => ReceivingDraft | null, restore: (draft: ReceivingDraft, open: boolean, costRecordId: string) => void, legacyPending = false, onAccessLost: () => void = () => {},
  /** Told each time the server has given up a cost, so that the row frozen for it can open again. */ onAbandoned: (costRecordId: string) => void = () => {}) {
  const actorUserId = scope?.actorUserId, businessId = scope?.businessId, venueId = scope?.venueId;
  const identity = actorUserId ? `${actorUserId}:${businessId}:${venueId}` : null;
  const [state, setState] = useState<{ identity: string | null; verification: Verification; checking: boolean; allowed: boolean; blocked: boolean; record: PrivateCostRecord | null; draft: CostDraft | null; notice: string | null; /** What another window saved over this cost, until the person chose. */ conflict: PrivateCostRecord | null; /** Why this cost can only be discarded: its receipt is finished, or no longer the one on the screen. */ stray: StrayCost | null; outstanding: number; retentionUncertain: boolean; boundPending: boolean; phase: "idle" | "preparing" | "recovering" | "abandoning" }>(
    { identity: null, verification: "checking", checking: true, allowed: false, blocked: false, record: null, draft: null, notice: null, conflict: null, stray: null, outstanding: 0, retentionUncertain: false, boundPending: false, phase: "idle" });
  const generation = useRef(0), validation = useRef(0), authorization = useRef(gate());
  const current = useRef(state), restoreRef = useRef(restore), getDraftRef = useRef(getDraft), lostRef = useRef(onAccessLost), legacyRef = useRef(legacyPending), abandonedRef = useRef(onAbandoned);
  const initialRecoveryComplete = useRef(false), setAside = useRef(false);
  const serial = useRef<Promise<unknown>>(Promise.resolve()), localVersion = useRef(0), savedVersion = useRef(0), recordId = useRef<string | null>(null), sent = useRef<CostDraft | null>(null);
  useEffect(() => { restoreRef.current = restore; getDraftRef.current = getDraft; lostRef.current = onAccessLost; legacyRef.current = legacyPending; abandonedRef.current = onAbandoned; });
  const update = useCallback((patch: Partial<typeof state>) => { current.current = { ...current.current, ...patch }; setState(current.current); }, []);
  const cancelIdentity = useCallback(() => { ++generation.current; ++validation.current; authorization.current.release(); authorization.current = gate(); }, []);
  const purge = useCallback(() => { cancelIdentity(); lostRef.current(); recordId.current = null; sent.current = null; update({ identity: null, verification: "denied", checking: false, allowed: false, blocked: true, record: null, draft: null, notice: "Your access to costs changed.", conflict: null, stray: null, outstanding: 0, retentionUncertain: false, boundPending: false, phase: "idle" }); }, [cancelIdentity, update]);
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
  /**
   * Brings back the cost this person left at the venue, if there is one. Null when the answer came too late to belong to them.
   * With `onto`, the receipt on the screen stays: a cost of another one is shown by itself, and never put on this one.
   */
  const recover = useCallback(async (partition: ReceivingScope, current: () => boolean, onto?: ReceivingDraft): Promise<Partial<typeof state> | null> => {
    const pointer = readCostPointer(partition), waiting = pointer ? null : waitingCostRecord(partition);
    let record = await readPrivateCost(partition, pointer?.id); if (!current()) return null;
    if (pointer && !record) throw new Error("cost_record_missing");
    // The reference is gone, but a row is still frozen for its cost: only that record can say what became of it.
    if (waiting && (!record || record.id !== waiting && record.state !== "draft" && record.state !== "prepared")) { record = await readPrivateCost(partition, waiting); if (!current()) return null; }
    if (record && record.state !== "abandoned") {
      // A receipt without a cost is waiting for its answer. An open cost can wait too, and comes back once that receipt is settled.
      if (legacyRef.current && record.state === "draft") { setAside.current = true; return { notice: ASIDE }; }
      const key = record.state === "draft" ? record.draft.attempt?.operationKey : undefined;
      const stray = key && isFinishedReceipt(partition, key) ? "saved" : onto && record.state === "draft" && !isSameReceipt(record.draft, onto) ? "moved" : null;
      if (stray) { recordId.current = record.id; sent.current = null; return { record, draft: { ...record.draft, costConfirmed: false }, stray, boundPending: false, notice: STRAY[stray] }; }
      if (legacyRef.current || !saveCostPointer(record)) throw new Error("cost_recovery_conflict");
      const draft = recoveredCost(record, pointer, getDraftRef.current()), open = record.state === "draft";
      recordId.current = record.id; sent.current = null; restoreRef.current(costFreeDraft(draft), open, record.id);
      return { record, draft, boundPending: !open, notice: NOTE.costBack };
    }
    if (record) { dropCostPointer(partition, record.id); abandonedRef.current(record.id); }
    return {};
  }, []);
  useEffect(() => {
    cancelIdentity(); const token = generation.current, epoch = validation.current;
    initialRecoveryComplete.current = false; setAside.current = false; serial.current = Promise.resolve(); localVersion.current = 0; savedVersion.current = 0; recordId.current = null; sent.current = null;
    void Promise.resolve().then(async () => {
      if (token !== generation.current || epoch !== validation.current) return;
      update({ identity, verification: "checking", checking: true, allowed: false, blocked: false, record: null, draft: null, notice: null, conflict: null, stray: null, outstanding: 0, retentionUncertain: false, boundPending: false, phase: "idle" });
      if (!identity || !actorUserId || !businessId || !venueId) return;
      try {
        const partition = receivingScopeSchema.parse({ actorUserId, businessId, venueId });
        const allowed = await loadCostPermission(partition); if (token !== generation.current || epoch !== validation.current) return;
        const pointer = readCostPointer(partition);
        if (!allowed) { lostRef.current(); update({ verification: "denied", checking: false, allowed: false, blocked: pointer !== null, notice: pointer ? "A receipt with a cost is waiting here. You need access to costs before it can be finished." : null }); return; }
        const found = await recover(partition, () => token === generation.current && epoch === validation.current); if (!found) return;
        update({ verification: "verified", checking: false, allowed: true, ...found });
        initialRecoveryComplete.current = true; authorization.current.release();
      } catch (error) {
        if (token !== generation.current || epoch !== validation.current) return;
        lostRef.current(); update({ verification: error instanceof CostAccessError ? "denied" : "unavailable", checking: false, allowed: false, blocked: true, record: null, draft: null, notice: "We couldn’t check for a receipt with a cost. Check your access before continuing." });
      }
    });
    return cancelIdentity;
  }, [identity, actorUserId, businessId, venueId, update, cancelIdentity, recover]);
  useEffect(() => {
    if (legacyPending || !setAside.current || state.verification !== "verified" || !actorUserId || !businessId || !venueId) return;
    const token = generation.current, epoch = validation.current; setAside.current = false;
    const live = () => token === generation.current && epoch === validation.current;
    // Nothing new may start until that cost is back: the venue has room for one open cost.
    void Promise.resolve().then(() => { if (live()) update({ checking: true, notice: null }); return recover({ actorUserId, businessId, venueId }, live); })
      .then(found => { if (found) update({ checking: false, ...found }); else setAside.current = true; }, () => { if (live()) update({ checking: false, notice: "The cost you were entering couldn’t be read. Reload this page to get it back." }); });
  }, [legacyPending, state.verification, actorUserId, businessId, venueId, recover, update]);
  // Revalidate authorization without awaiting the parked save queue or reading an
  // older server draft over newer memory. The parent first verifies fresh context.
  async function verifyAccess(partition: ReceivingScope) {
    const token = generation.current, epoch = ++validation.current;
    const matches = () => token === generation.current && epoch === validation.current && current.current.identity === partitionKey(partition);
    try {
      const allowed = await loadCostPermission(partition); if (!matches()) return false;
      if (!allowed) {
        if (!current.current.draft && !current.current.record && !current.current.boundPending && !readCostPointer(partition)) { initialRecoveryComplete.current = false; lostRef.current(); update({ verification: "denied", checking: false, allowed: false, blocked: false }); authorization.current.release(); return true; }
        purge(); return false;
      }
      let found: Partial<typeof state> = {};
      if (!initialRecoveryComplete.current && !current.current.draft && !current.current.record) {
        const recovered = await recover(partition, matches); if (!recovered) return false;
        // Only the failed first look was in the way, and it has an answer now: nothing on this page is waiting to be kept.
        initialRecoveryComplete.current = true; found = { blocked: false, retentionUncertain: false, ...recovered };
      }
      update({ verification: "verified", checking: false, allowed: true, notice: current.current.blocked && found.blocked !== false ? "The latest cost isn’t kept yet. Try keeping it again." : null, ...found });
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
  const live = canExposePrivate ? state : { ...state, allowed: false, checking: state.verification === "checking", record: null, draft: null, conflict: null, blocked: true };
  function fail(error: unknown, token: number, epoch?: number) {
    if (token !== generation.current || epoch !== undefined && epoch !== validation.current) return;
    if (error instanceof CostAccessError) purge();
    else if (error instanceof Error && error.message === "cost_prepared_review_conflict") update({ blocked: true, retentionUncertain: true, notice: "Another window is already saving this receipt with a different cost. Discard the cost here to see that receipt." });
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
      sent.current = draft;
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
    if (onlyTyped(value)) { update({ notice: UNSAVED }); return false; }
    if (value.outstanding || value.retentionUncertain || value.phase !== "idle" || value.verification !== "verified" && (value.draft || value.boundPending)) {
      update({ notice: "Keep this page open until the latest cost is kept." }); return false;
    } return true;
  }
  useEffect(() => {
    const blocked = () => { const v = current.current; return Boolean(onlyTyped(v) || v.outstanding || v.retentionUncertain || v.phase !== "idle" || v.verification !== "verified" && (v.draft || v.boundPending)); };
    const guard = (event: Event) => { if (!blocked()) return; event.preventDefault(); if (onlyTyped(current.current)) update({ notice: UNSAVED }); };
    const unload = (event: BeforeUnloadEvent) => { if (blocked()) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("terroir:workspace-navigation", guard); window.addEventListener("beforeunload", unload);
    return () => { window.removeEventListener("terroir:workspace-navigation", guard); window.removeEventListener("beforeunload", unload); };
  }, [update]);
  /** The price can change while no save or answer is outstanding for it. A cost that was never kept has no record yet. */
  const editable = (now: typeof state) => now.identity === identity && now.verification === "verified" && now.allowed && now.draft !== null
    && (now.record === null || now.record.state === "draft") && now.phase === "idle";
  /** Typing stays on this page. The server hears of a price only once the person ticks that it is right. */
  function edit(patch: Partial<Pick<CostDraft, "costAmount" | "costCurrency" | "costConfirmed">>) {
    const latest = current.current;
    if (!editable(latest) || latest.blocked || latest.stray) return;
    const draft = { ...latest.draft!, ...patch, costConfirmed: patch.costConfirmed ?? false }; update({ draft, notice: null });
    if (draft.costConfirmed) void enqueue(draft).catch(() => {});
  }
  function syncBase(receipt: ReceivingDraft) {
    const latest = current.current; if (!editable(latest) || latest.stray) return;
    const draft = rebaseCost(latest.draft!, receipt); if (draft !== latest.draft) update({ draft });
  }
  /**
   * The person took the list another window saved, and this is the receipt on the screen now. A price says what one receipt cost, so when that is
   * another receipt the price typed here goes, and the server is asked what it has for the new one.
   */
  async function adopt(receipt: ReceivingDraft) {
    const latest = current.current; if (!editable(latest) || latest.stray) return;
    if (isSameReceipt(latest.draft!, receipt)) { syncBase(receipt); return; }
    const token = generation.current, epoch = validation.current, partition = latest.draft!.scope, mine = () => token === generation.current && epoch === validation.current;
    const dropped = typedPriceDropped(latest.draft!, latest.record);
    initialRecoveryComplete.current = false; update({ checking: true, notice: null }); await serial.current; if (!mine()) return;
    const old = current.current.record; forget({ checking: true, blocked: false, retentionUncertain: false });
    try {
      // Without the reference, the price can't slip onto this receipt after a reload either.
      if (old) dropCostPointer(partition, old.id);
      const found = await recover(partition, mine, receipt); if (!found) return;
      initialRecoveryComplete.current = true; update({ checking: false, ...found, notice: [dropped, found.notice].filter(Boolean).join(" ") || null });
    } catch { if (mine()) update({ checking: false, notice: [dropped, "The cost saved for this receipt couldn’t be read. Reload this page to get it back."].filter(Boolean).join(" ") }); }
  }
  function enable() {
    const receipt = getDraftRef.current();
    if (current.current.verification !== "verified" || current.current.identity !== identity || !receipt || legacyPending || !live.allowed || live.checking || current.current.record || current.current.draft || live.blocked || current.current.phase !== "idle") return;
    update({ draft: upgradeCostDraft(receipt), notice: null });
  }
  /** Nothing of this cost is left on the page. */
  function forget(patch: Partial<typeof state> = {}) {
    recordId.current = null; sent.current = null; localVersion.current = 0; savedVersion.current = 0;
    update({ record: null, draft: null, boundPending: false, conflict: null, stray: null, notice: null, ...patch });
  }
  /** Looks up what the server has for this cost, also when another window holds the venue's one open cost under its own id. */
  async function findRemote(intent: ReturnType<typeof capture>) {
    const { record, draft } = current.current;
    const own = await readPrivateCost(intent.partition, intent.id); intent.check();
    const remote = own || record ? own : await readPrivateCost(intent.partition); intent.check();
    // An old, finished record of another receipt says nothing about this one.
    const relevant = remote && remote.id !== intent.id && ["abandoned", "recorded"].includes(remote.state) ? null : remote;
    return readRemote(relevant, { id: intent.id, known: record, sent: sent.current, draft: draft! });
  }
  const askWhich = (record: PrivateCostRecord) => update({ conflict: record, blocked: true, notice: isForOtherReceipt(record, current.current.draft) ? "The cost of another receipt is still open, and only one can be open at a time." : "Another window saved a different cost. Choose which one is right." });
  async function prepare(submission: ReceiptSubmission) {
    if (current.current.verification !== "verified" || current.current.identity !== identity || !scope || !live.allowed || live.checking || live.blocked || live.stray || current.current.phase !== "idle") throw new Error("cost_not_ready");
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
    } catch (error) { fail(error, intent.token, intent.epoch); throw new Error("cost_prepare_unavailable"); }
    finally { if (intent.sameLifetime()) update({ phase: "idle", retentionUncertain: current.current.blocked || current.current.outstanding > 0 || savedVersion.current !== localVersion.current }); }
  }
  async function retryRetention() {
    if (current.current.verification !== "verified" || current.current.identity !== identity || !scope || !live.allowed || !current.current.draft || current.current.phase !== "idle") return false;
    const intent = capture(), desired = current.current.draft!; update({ phase: "recovering", retentionUncertain: true });
    try {
      await serial.current; intent.check();
      const allowed = await loadCostPermission(intent.partition); intent.check(); if (!allowed) throw new CostAccessError();
      const remote = await findRemote(intent);
      if (remote.kind === "theirs") { askWhich(remote.record); return false; }
      if (remote.kind === "gone") {
        dropCostPointer(intent.partition, intent.id); abandonedRef.current(intent.id);
        // Discarded in another window: a price typed here since then is still this person's, as a new one to check.
        if (hasUnsavedPrice(desired, current.current.record)) forget({ draft: { ...desired, costConfirmed: false }, blocked: false, notice: "This cost was discarded in another window. The cost you typed here is still on this page: check it again." });
        else forget({ blocked: false, notice: NOTE.costDiscarded });
        return true;
      }
      if (remote.kind === "bound") {
        if (JSON.stringify(remote.record.draft) !== JSON.stringify(costDraftSchema.parse(desired))) throw new Error("cost_prepared_review_conflict");
        if (!saveCostPointer(remote.record)) throw new Error("cost_pointer_unavailable");
        recordId.current = remote.record.id; savedVersion.current = localVersion.current; update({ record: remote.record, draft: remote.record.draft, blocked: false, boundPending: true, notice: NOTE.sendingBack }); return true;
      }
      sent.current = desired;
      const retained = await writePrivateCost(intent.partition, { action: "save", id: intent.id, expectedRevision: remote.kind === "ours" ? remote.record.revision : 0, draft: desired }); intent.check();
      if (!saveCostPointer(retained)) throw new Error("cost_pointer_unavailable");
      savedVersion.current = localVersion.current; update({ record: retained, draft: desired, blocked: false, boundPending: false, notice: NOTE.costKept }); return true;
    } catch (error) { fail(error, intent.token, intent.epoch); return false; }
    finally { if (intent.sameLifetime()) update({ phase: "idle", retentionUncertain: current.current.blocked || current.current.outstanding > 0 || savedVersion.current !== localVersion.current }); }
  }
  /** The person's answer when two windows saved different costs. Nothing is sent: the price that stays has to be checked again first. */
  function resolveConflict(keep: "mine" | "theirs") {
    const { conflict, draft } = current.current;
    if (!canExposePrivate || !conflict || !draft || isForOtherReceipt(conflict, draft) || current.current.verification !== "verified" || current.current.phase !== "idle" || !saveCostPointer(conflict)) return false;
    recordId.current = conflict.id; sent.current = null; savedVersion.current = localVersion.current;
    update({ record: conflict, conflict: null, blocked: false, boundPending: false, retentionUncertain: false, notice: "Check the cost again, then tick that it is right.",
      draft: { ...draft, costConfirmed: false, ...(keep === "theirs" ? { costAmount: conflict.draft.costAmount, costCurrency: conflict.draft.costCurrency } : {}) } });
    return true;
  }
  /** The person gives up the open cost of another receipt, so that this one can be kept. The server drops it only as it was shown. */
  async function discardOther() {
    const { conflict, draft } = current.current;
    if (!canExposePrivate || !conflict || !isForOtherReceipt(conflict, draft) || current.current.verification !== "verified" || current.current.phase !== "idle") return false;
    const intent = capture(); update({ phase: "abandoning", retentionUncertain: true });
    try {
      await writePrivateCost(intent.partition, { action: "abandon", id: conflict.id, expectedRevision: conflict.revision }); intent.check();
      dropCostPointer(intent.partition, conflict.id); abandonedRef.current(conflict.id);
      if (conflict.id === intent.id) { recordId.current = null; update({ record: null }); }
      update({ conflict: null, blocked: false, retentionUncertain: false, draft: { ...current.current.draft!, costConfirmed: false }, notice: "The other cost was discarded. Tick that this one is right to keep it." }); savedVersion.current = localVersion.current; return true;
    } catch (error) {
      if (error instanceof CostAccessError) fail(error, intent.token, intent.epoch);
      else if (intent.sameLifetime()) update({ conflict: null, blocked: true, notice: "The other cost couldn’t be discarded, or it changed since. Try keeping this cost again to see it." });
      return false;
    } finally { if (intent.sameLifetime()) update({ phase: "idle", retentionUncertain: current.current.blocked }); }
  }
  /** Drops a cost whose receipt is not in stock: one that is only on this page, one the server keeps, or a prepared one the ledger never took. */
  async function abandon() {
    const now = current.current;
    if (now.verification !== "verified" || now.identity !== identity || !scope || !live.allowed || live.checking || now.phase !== "idle" || !now.draft) return false;
    if (recordId.current === null) { forget({ blocked: false, retentionUncertain: false }); return true; }
    if (now.blocked && now.record?.state === "recorded") return false;
    const intent = capture(); update({ phase: "abandoning", retentionUncertain: true });
    try {
      await serial.current; intent.check();
      const allowed = await loadCostPermission(intent.partition); intent.check(); if (!allowed) throw new CostAccessError();
      let record = current.current.record;
      if (current.current.blocked || !record) {
        // The last save has no answer, so what is discarded is what the server has, and only if this window wrote it.
        const remote = await findRemote(intent);
        if (remote.kind === "theirs" && isForOtherReceipt(remote.record, current.current.draft)) { forget({ blocked: false, notice: "This cost was discarded. The cost of the other receipt is still open." }); return true; }
        if (remote.kind === "theirs") { askWhich(remote.record); return false; }
        if (remote.kind === "bound" && remote.record.id !== intent.id) { forget({ blocked: false, notice: "This cost was discarded. Another receipt with a cost is being saved in another window: finish it there, or reload this page." }); return true; }
        // The exact request this page shows, after an earlier try to discard it failed. The server still refuses when it is in stock.
        const same = remote.kind === "bound" && remote.record.state === "prepared" && now.record?.state === "prepared" && remote.record.revision === now.record.revision;
        if (remote.kind === "bound" && !same) { if (!saveCostPointer(remote.record)) throw new Error("cost_pointer_unavailable"); restoreRef.current(costFreeDraft(remote.record.draft), false, remote.record.id); update({ record: remote.record, draft: remote.record.draft, blocked: false, boundPending: true, conflict: null, notice: NOTE.sendingBack }); return false; }
        record = remote.kind === "ours" || remote.kind === "bound" ? remote.record : null;
        if (!record) { dropCostPointer(intent.partition, intent.id); if (remote.kind === "gone") abandonedRef.current(intent.id); forget({ blocked: false }); return true; }
        if (!saveCostPointer(record)) throw new Error("cost_pointer_unavailable");
      }
      if (record.id !== intent.id || (record.state !== "draft" && record.state !== "prepared")) throw new Error("cost_attempt_frozen");
      intent.check(); await writePrivateCost(intent.partition, { action: "abandon", id: intent.id, expectedRevision: record.revision }); intent.check();
      dropCostPointer(intent.partition, intent.id);
      forget({ blocked: false }); abandonedRef.current(intent.id); return true;
    } catch (error) { fail(error, intent.token, intent.epoch); return false; }
    finally { if (intent.sameLifetime()) update({ phase: "idle", retentionUncertain: current.current.blocked || current.current.outstanding > 0 || savedVersion.current !== localVersion.current }); }
  }
  function complete(expected: PrivateCostRecord) {
    if (!canExposePrivate || current.current.verification !== "verified" || current.current.identity !== partitionKey(expected.scope) || current.current.record?.id !== expected.id || current.current.record?.revision !== expected.revision) return false;
    if (!clearCostPointer(receivingScopeSchema.parse(scopeIdentity(scope!)), expected)) { update({ blocked: true }); return false; }
    forget(); return true;
  }
  return { ...live, canExposePrivate, costFreeAllowed: state.identity === identity && state.verification === "denied" && !state.blocked && !state.draft && !state.record && !state.boundPending, accessStatus: () => current.current.verification, canDispatchRecord: (expected: PrivateCostRecord) => current.current.verification === "verified" && current.current.allowed && current.current.identity === partitionKey(expected.scope) && current.current.record?.id === expected.id && current.current.record?.revision === expected.revision, hasBoundPending: state.boundPending || state.record?.state === "prepared" || state.record?.state === "recorded", suspendAccess, verifyAccess, unavailableAccess, purgeAccess: purge,
    /** Typed, not ticked, and kept nowhere but on this page. */ unsaved: onlyTyped(live),
    /** Read now, not at the last render: false once the price has to be checked again, or there is no cost. */ isConfirmed: () => current.current.draft?.costConfirmed === true,
    /** False while a cost is open that was checked for other details than this receipt has now. */
    fits: (submission: ReceiptSubmission) => current.current.draft === null || current.current.boundPending || costFits(current.current.draft, submission),
    /** Waits for the last save. The id of the cost the server then has, or null when it isn't kept. */
    kept: async () => { await serial.current; const now = current.current; return now.verification === "verified" && !now.blocked && now.record !== null && now.record.id === recordId.current ? now.record.id : null; },
    resolveConflict, discardOther, enable, edit, syncBase, adopt, prepare, complete, abandon, retryRetention, canLeave, setAmount: (costAmount: string) => edit({ costAmount }), setCurrency: (costCurrency: CostCurrency) => edit({ costCurrency }), setConfirmed: (costConfirmed: boolean) => edit({ costConfirmed }) };
}
function scopeIdentity(scope: PilotScopeView) { return { actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }; }

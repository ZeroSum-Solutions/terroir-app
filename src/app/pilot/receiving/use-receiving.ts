"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { saveReceivingDraft, receivingScopeSchema, type ReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import { isLedgerText } from "@/domains/pilot/receiving/text-rules";
import { canChoose, loadReceivingContext, lookupProduct, submitReceipt } from "./receiving-api";
import type { ContextState, LookupCandidateView, LookupResultView, PilotScopeView, ReceiptView } from "./receiving-api";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { useDeliveryReview } from "./use-delivery-review";
import { deliveryIssues, zeroDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { isNote, NOTE } from "./receiving-notes";
import { useReceivingCost } from "./use-receiving-cost";
import { costElsewhere } from "./cost-retention";
import type { ReceiptSubmission } from "./receiving-api";
import { saveRows, type SaveResult } from "./delivery-list/save-run";
import { releaseRow, reopenRow } from "./delivery-list/release-row";
import { clearSetupStorage } from "../setup/setup-api";
import { completePendingReceipt, preparePendingReceipt, type PendingReceipt } from "./pending-receipt";
import { readSavedEntries } from "./saved-entries";
import { sendReceipt } from "./send-receipt";

type Selection = { businessId: string; venueId: string };
type Attempt = { candidate: LookupCandidateView; operationKey: string };

const CHOOSE_ROW = "Choose this wine’s row in the delivery list first, or clear the list.";
const FULL = "This delivery already has 100 wines, the most one delivery can hold. Finish its open rows, then start a new delivery for this wine.";

/** Every async response belongs to one context generation; storage owns the exact uncertain attempt. */
export function useReceiving(initialScope?: Selection) {
  const [context, setContext] = useState<ContextState>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [lookup, setLookup] = useState<LookupResultView | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [packageCount, setPackageCount] = useState("1");
  const [sourceRef, setSourceRef] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<ReceiptView | null>(null);
  const [busy, setBusy] = useState(false);
  const [legacyPending, setPending] = useState<PendingReceipt | null>(null);
  const [recoveryBlocked, setRecoveryBlocked] = useState(false);
  const [interacted, setInteracted] = useState(false);
  const [selectingKey, setSelectingKey] = useState<string | null>(null);
  const [access, setAccess] = useState<"verified" | "checking" | "unavailable">("verified");
  const [listSave, setListSave] = useState<{ run: number; running: boolean; result: SaveResult | null } | null>(null);
  /** Goes up with every receipt the ledger took, so past receipts are read again. */
  const [stockChanges, setStockChanges] = useState(0);
  const listRun = useRef(0), toAdopt = useRef<ReceivingDraft | null>(null);
  const retainedScope = useRef<PilotScopeView | null>(null);
  const accessActions = useRef<{ cost: ReturnType<typeof useReceivingCost>; delivery: ReturnType<typeof useDeliveryReview> } | null>(null);
  const draftRef = useRef<ReceivingDraft | null>(null);
  const generationRef = useRef(0);
  const workingRef = useRef<number | null>(null);
  const selectingRef = useRef(false);
  const retentionGuardRef = useRef<() => boolean>(() => true);

  const resetDisplay = useCallback(() => {
    draftRef.current = null; toAdopt.current = null;
    setQuery(""); setLookup(null); setAttempt(null); setPending(null); setRecorded(null);
    setPackageCount("1"); setSourceRef(""); setNotice(null); setRecoveryBlocked(false); setBusy(false); setListSave(null);
  }, []);

  const applyContext = useCallback((next: ContextState) => {
    resetDisplay(); retainedScope.current = next.kind === "ready" ? next.scope : null; setAccess("verified");
    // What someone else typed for a missing wine goes, also when only a return to the tab shows that they left.
    if (next.kind === "ready") clearSetupStorage(next.scope.actorUserId); else if (next.kind === "signed-out") clearSetupStorage();
    if (next.kind === "ready") {
      const kept = readSavedEntries(next.scope);
      if (kept.draft) {
        draftRef.current = kept.draft; setQuery(kept.draft.query); setPackageCount(kept.draft.packageCount); setSourceRef(kept.draft.sourceRef); setAttempt(kept.draft.attempt);
        if (kept.draft.attempt) setNotice(NOTE.receiptBack);
      } else setNotice("This browser can’t keep or read your receiving entries, so no receipt can be started.");
      if (kept.blocked) setRecoveryBlocked(true);
      if (kept.pending) {
        setPending(kept.pending);
        setAttempt({ candidate: kept.pending.candidate, operationKey: kept.pending.submission.operationKey });
        setPackageCount(String(kept.pending.submission.packageCount));
        setSourceRef(kept.pending.submission.sourceRef);
      }
    }
    setContext(next);
  }, [resetDisplay]);

  const initialBusiness = initialScope?.businessId;
  const initialVenue = initialScope?.venueId;
  useEffect(() => {
    const tracker = generationRef;
    const generation = ++tracker.current;
    // Block old-scope handlers immediately; reset React state in the async load transition.
    workingRef.current = generation;
    selectingRef.current = false;
    const selection = initialBusiness !== undefined && initialVenue !== undefined
      ? { businessId: initialBusiness, venueId: initialVenue } : undefined;
    void Promise.resolve().then(async () => {
      if (generation !== tracker.current) return;
      setSelectingKey(null); resetDisplay(); setContext({ kind: "loading" });
      const next = await loadReceivingContext(selection);
      if (generation !== tracker.current) return;
      workingRef.current = null;
      applyContext(next);
    });
    return () => { ++tracker.current; };
  }, [initialBusiness, initialVenue, resetDisplay, applyContext]);

  const loadContext = useCallback(async (selection?: Selection, chosen = false, forceSessionRefresh = false) => {
    if (!forceSessionRefresh && !retentionGuardRef.current()) { setNotice(accessActions.current?.cost.unsaved ? null : "Keep this page open until your latest entries are kept."); return; }
    if (selectingRef.current) return;
    selectingRef.current = true;
    const generation = ++generationRef.current;
    workingRef.current = null;
    resetDisplay(); setInteracted(true);
    if (chosen && selection) setSelectingKey(`${selection.businessId}:${selection.venueId}`);
    else setContext({ kind: "loading" });
    const next = await loadReceivingContext(selection);
    if (generation !== generationRef.current) return;
    applyContext(next);
    selectingRef.current = false; setSelectingKey(null);
  }, [applyContext, resetDisplay]);

  /** A receipt that came back with its cost needs a row to be checked in. It waits until the list is on the screen. */
  const adoptRecovered = useCallback(() => {
    const receipt = toAdopt.current; if (!receipt || !accessActions.current) return;
    const result = accessActions.current.delivery.adoptReview(receipt); if (result === "later") return;
    toAdopt.current = null;
    if (result === "refused") setNotice("A cost you were entering is back, but its wine has no open row in this delivery list. Discard the cost to go on with the list.");
  }, []);
  const verifyReceivingAccess = useCallback(async () => {
    const previous = retainedScope.current;
    if (!previous || !accessActions.current) return;
    const generation = ++generationRef.current;
    workingRef.current = generation; selectingRef.current = false;
    accessActions.current.cost.suspendAccess(); setAccess("checking"); setBusy(false);
    const next = await loadReceivingContext({ businessId: previous.businessId, venueId: previous.venueId });
    if (generation !== generationRef.current) return;
    if (next.kind === "unavailable") { accessActions.current.cost.unavailableAccess(); setAccess("unavailable"); return; }
    if (next.kind !== "ready" || next.scope.actorUserId !== previous.actorUserId || next.scope.businessId !== previous.businessId || next.scope.venueId !== previous.venueId) {
      accessActions.current.cost.purgeAccess(); accessActions.current.delivery.purgeAccess(); workingRef.current = null; applyContext(next); return;
    }
    const allowed = await accessActions.current.cost.verifyAccess(receivingScopeSchema.parse({ actorUserId: next.scope.actorUserId, businessId: next.scope.businessId, venueId: next.scope.venueId }));
    if (generation !== generationRef.current) return;
    if (!allowed) {
      if (accessActions.current.cost.accessStatus() === "denied") { accessActions.current.delivery.purgeAccess(); workingRef.current = null; applyContext({ kind: "denied" }); }
      else setAccess("unavailable");
      return;
    }
    retainedScope.current = next.scope; accessActions.current.delivery.resumeAccess(); adoptRecovered();
    setContext(next); setAccess("verified"); workingRef.current = null;
  }, [applyContext, adoptRecovered]);
  useEffect(() => {
    const handler = (event: Event) => {
      if (isPilotVisibilityCheck(event) && retainedScope.current) { void verifyReceivingAccess(); return; }
      // Unsent typing for a missing wine belongs to the person who left.
      if (!isPilotVisibilityCheck(event)) clearSetupStorage();
      ++generationRef.current; retainedScope.current = null;
      selectingRef.current = false; workingRef.current = null;
      resetDisplay(); setSelectingKey(null); setContext({ kind: "loading" }); setAccess("verified");
      void loadContext(initialScope, false, true);
    };
    window.addEventListener("terroir:session-changed", handler); return () => window.removeEventListener("terroir:session-changed", handler);
  }, [loadContext, initialScope, resetDisplay, verifyReceivingAccess]);
  useEffect(() => {
    const guard = (event: Event) => { if (recoveryBlocked) { event.preventDefault(); setNotice(shown => shown && !isNote(shown) ? shown : "This browser hasn’t kept your receiving entries yet, so stay on this page."); } };
    window.addEventListener("terroir:workspace-navigation", guard); return () => window.removeEventListener("terroir:workspace-navigation", guard);
  }, [recoveryBlocked]);
  const scope = context.kind === "ready" ? context.scope : null;
  const cost = useReceivingCost(scope, () => draftRef.current, (draft, open) => {
    // This projection deliberately contains only v1 cost-free fields.
    draftRef.current = draft; setQuery(draft.query); setPackageCount(draft.packageCount); setSourceRef(draft.sourceRef); setAttempt(draft.attempt);
    setNotice(shown => shown === NOTE.receiptBack ? null : shown); // The cost says more: it has to be checked again.
    if (!saveReceivingDraft(draft)) setRecoveryBlocked(true);
    if (open) { toAdopt.current = draft; adoptRecovered(); }
  }, legacyPending !== null, () => setRecorded(previous => {
    if (!previous) return null;
    try { return Object.prototype.hasOwnProperty.call(JSON.parse(previous.canonicalSubmission), "cost") ? null : previous; } catch { return null; }
  }), (key, elsewhere) => {
    const delivery = accessActions.current?.delivery; if (legacyPending) return true; if (!delivery) return false;
    delivery.resumeAccess(); // Costs are asked about first on a return to the tab, and this only comes after a yes.
    const locked = delivery.keptRows().some(row => row.operationKey === key && row.status === "prepared"), open = delivery.release(key);
    if (open && locked && elsewhere) setNotice("The cost on this receipt was discarded, in another tab or on another device. Look at past receipts first: it may have been saved there. If not, check it and add its cost again.");
    if (!open && !elsewhere) { setRecoveryBlocked(true); setNotice("The unsent cost was discarded, but this browser couldn’t open its row for changes again."); }
    return open;
  });
  const privateRecord = cost.record && (cost.record.state === "prepared" || cost.record.state === "recorded") ? cost.record : null;
  const privateSubmission = privateRecord?.submission && privateRecord.draft.attempt ? { version: 1 as const, scope: privateRecord.scope,
    candidate: privateRecord.draft.attempt.candidate,
    submission: { ...privateRecord.submission, costRecord: { id: privateRecord.id, revision: privateRecord.revision } } } : null;
  const pending = privateSubmission ?? legacyPending;
  const delivery = useDeliveryReview(scope, pending, (row) => {
    if (!scope?.actorUserId) return false;
    const draft: ReceivingDraft = { version: 1, scope: receivingScopeSchema.parse({ actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }),
      query: row?.product ?? "", packageCount: row ? row.accepted : "1", sourceRef: row?.sourceRef ?? "",
      attempt: row?.candidate && row.operationKey ? { candidate: row.candidate, operationKey: row.operationKey } : null };
    draftRef.current = draft; setQuery(draft.query); setPackageCount(draft.packageCount); setSourceRef(draft.sourceRef); setAttempt(draft.attempt); setLookup(null);
    // The last saved receipt is not this row's: its success card would stand over other numbers.
    if (row) { setRecorded(null); cost.syncBase(draft); if (!draft.attempt && row.disposition === "substitution") setNotice(NOTE.substituted); }
    const kept = saveReceivingDraft(draft); if (!kept) setRecoveryBlocked(true); return kept;
  }, () => draftRef.current);
  useEffect(() => { retentionGuardRef.current = () => cost.canLeave() && delivery.canLeave(); }, [cost, delivery]);
  useLayoutEffect(() => { accessActions.current = { cost, delivery }; });
  const costBlocked = access !== "verified" || cost.checking || cost.blocked && !cost.costFreeAllowed || delivery.blocked || cost.hasBoundPending && !pending;

  function edit(patch: Partial<Pick<ReceivingDraft, "query" | "packageCount" | "sourceRef" | "attempt">>) {
    if (!draftRef.current || pending || costBlocked || workingRef.current !== null) return;
    const next = { ...draftRef.current, ...patch };
    const retained = patch.attempt ? delivery.bind(patch.attempt.candidate, patch.attempt.operationKey, next.query, next.packageCount, next.sourceRef)
      : delivery.row ? delivery.edit({ ...(patch.query !== undefined ? { product: patch.query, candidate: null, operationKey: null } : {}),
        ...(patch.packageCount !== undefined ? { accepted: patch.packageCount } : {}), ...(patch.sourceRef !== undefined ? { sourceRef: patch.sourceRef } : {}) }) : true;
    if (!retained) { setNotice(delivery.changedElsewhere() ? null : patch.attempt && delivery.full ? FULL : patch.attempt && delivery.needsRow ? CHOOSE_ROW : "This browser couldn’t keep that change, so nothing can be sent yet."); return; }
    const saved = saveReceivingDraft(next); draftRef.current = next; cost.syncBase(next);
    if (patch.query !== undefined) { setQuery(patch.query); setLookup(null); } if (patch.packageCount !== undefined) setPackageCount(patch.packageCount);
    if (patch.sourceRef !== undefined) setSourceRef(patch.sourceRef); if (patch.attempt !== undefined) setAttempt(patch.attempt);
    setRecoveryBlocked(!saved); if (!saved) setNotice("This browser couldn’t keep your entry, so nothing can be sent yet.");
  }
  /** Empties the entry form and its browser copy once a receipt or a row is finished. */
  function clearEntry(failed: string) {
    if (!draftRef.current) return true;
    const draft = { ...draftRef.current, query: "", packageCount: "1", sourceRef: "", attempt: null }; draftRef.current = draft;
    setQuery(""); setPackageCount("1"); setSourceRef("");
    const kept = saveReceivingDraft(draft); if (!kept) { setRecoveryBlocked(true); setNotice(failed); } return kept;
  }
  function chooseCandidate(candidate: LookupCandidateView) {
    if (pending || recoveryBlocked || busy || lookup?.kind !== "ambiguous" || !canChoose(lookup, candidate)
      || !lookup.candidates.some((item) => JSON.stringify(item) === JSON.stringify(candidate))) return;
    edit({ attempt: { candidate, operationKey: crypto.randomUUID() } }); setLookup(null);
  }
  /** Chooses a wine an owner just added, for the search that did not find it. Everything already entered stays. A row that became a substitution since is left alone: the wine added is the one that did not come. */
  function chooseAdded(candidate: LookupCandidateView, rowId: string | null, substituted: boolean): boolean {
    const row = delivery.keptRows().find((item) => item.id === rowId);
    if ((delivery.row?.id ?? null) !== rowId || (row?.disposition === "substitution") !== substituted) return false;
    if (pending || recoveryBlocked || costBlocked || busy || attempt || lookup?.kind !== "not_found" || workingRef.current !== null) return false;
    // Said first, so a warning that the browser could not keep the choice replaces it.
    setNotice(NOTE.wineAdded); edit({ attempt: { candidate, operationKey: crypto.randomUUID() } });
    if (draftRef.current?.attempt?.candidate.approvalId !== candidate.approvalId) return false;
    setLookup(null); return true;
  }
  /** Says what became of work sent earlier, but only while the screen still belongs to the person and venue it was sent for. */
  function tell(from: PilotScopeView, message: string) {
    const now = retainedScope.current;
    if (now && now.actorUserId === from.actorUserId && now.businessId === from.businessId && now.venueId === from.venueId) setNotice(message);
  }
  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || pending || recoveryBlocked || costBlocked || selectingRef.current || workingRef.current !== null) return;
    if (delivery.needsRow || delivery.full) { setNotice(delivery.full ? FULL : CHOOSE_ROW); return; }
    const generation = generationRef.current;
    workingRef.current = generation;
    setInteracted(true); setBusy(true); setNotice(null); setRecorded(null); setAttempt(null); setLookup(null);
    const outcome = await lookupProduct(scope, query);
    if (generation !== generationRef.current) return;
    workingRef.current = null;
    if (outcome.kind === "context") {
      ++generationRef.current; applyContext(outcome.state);
    } else if (outcome.kind === "error") setNotice(outcome.message);
    else {
      setLookup(outcome.result);
      const nextAttempt = outcome.result.kind === "exact" ? { candidate: outcome.result.candidate, operationKey: globalThis.crypto.randomUUID() } : null;
      if (draftRef.current) {
        const draft = { ...draftRef.current, attempt: nextAttempt }; draftRef.current = draft;
        if (nextAttempt && !delivery.bind(nextAttempt.candidate, nextAttempt.operationKey, draft.query, draft.packageCount, draft.sourceRef)) {
          // Another tab's change is asked about on its own; only a browser that can't keep the wine stops everything.
          if (!delivery.changedElsewhere()) { setRecoveryBlocked(true); setNotice("This browser couldn’t keep the wine you found, so nothing can be sent yet."); }
        }
        cost.syncBase(draft);
        if (!saveReceivingDraft(draft)) { setRecoveryBlocked(true); setNotice("This browser couldn’t keep the wine you found, so nothing can be sent yet."); }
      }
      setAttempt(nextAttempt);
    }
    setBusy(false);
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || !attempt || recoveryBlocked || costBlocked || selectingRef.current || workingRef.current !== null) return;
    const count = Number(packageCount);
    const reference = sourceRef.trim();
    if (!pending && packageCount === "0") {
      const row = delivery.row;
      if (!row || row.confirmedRevision !== row.revision || deliveryIssues(row).length) { setNotice("Check every number first, and say why anything differs."); return; }
      const generation = generationRef.current; workingRef.current = generation; setBusy(true); setNotice(null);
      try {
        if (cost.draft && !await cost.abandon()) {
          if (generation === generationRef.current) setNotice("The cost on this receipt couldn’t be discarded, so the row isn’t marked yet. Nothing was added to stock.");
          return;
        }
        if (generation !== generationRef.current) return;
        if (!delivery.zero()) throw new Error("delivery_not_retained");
        setAttempt(null); setLookup(null); setNotice(NOTE.noneAccepted);
        clearEntry("None accepted, so nothing was added to stock. This browser couldn’t clear the entry: reload this page before starting another.");
      } catch { if (generation === generationRef.current) { setRecoveryBlocked(true); setNotice("This browser couldn’t keep the row with none accepted. Nothing was added to stock."); } }
      finally { if (generation === generationRef.current) { workingRef.current = null; setBusy(false); } }
      return;
    }
    if (!pending && (!/^[0-9]{1,10}$/.test(packageCount) || !Number.isInteger(count) || count < 1 || count > 2_147_483_647 || !isLedgerText(reference, 400))) {
      setNotice("Enter a whole number and the invoice or delivery note number."); return;
    }
    const submission: ReceiptSubmission = pending?.submission ?? {
      operationKey: attempt.operationKey, approvalId: attempt.candidate.approvalId,
      packageId: attempt.candidate.packageId, packageCount: count, packageVolumeMl: attempt.candidate.volumeMl,
      sourceRef: reference, expectedActorUserId: scope.actorUserId,
    };
    if (!pending && !cost.fits(submission)) {
      if (draftRef.current) cost.syncBase(draftRef.current);
      setNotice("The cost was checked for other details than this receipt has now, so nothing was sent. Check the cost again, then save."); return;
    }
    const generation = generationRef.current;
    await sendReceipt({ scope, candidate: attempt.candidate, submission, pending, privateRecord }, {
      cost: { ...cost, abandon: abandonCost }, delivery, bound: () => accessActions.current?.cost.isBound() !== false,
      sent: () => setStockChanges(count => count + 1), unkeep: () => setPending(null),
      start: () => { workingRef.current = generation; setInteracted(true); setBusy(true); setNotice(null); setListSave(null); },
      current: () => generation === generationRef.current,
      mayDispatch: (sent, prepared) => workingRef.current === generation
        && retainedScope.current?.actorUserId === scope.actorUserId && retainedScope.current?.businessId === scope.businessId && retainedScope.current?.venueId === scope.venueId
        && draftRef.current?.attempt?.operationKey === sent.operationKey && sent.expectedActorUserId === scope.actorUserId
        && (!prepared || accessActions.current?.cost.canDispatchRecord(prepared) === true),
      say: setNotice, block: () => setRecoveryBlocked(true), keep: setPending,
      recorded: (receipt) => {
        setPending(null); setNotice(null); setRecorded(receipt); setLookup(null); setAttempt(null);
        // The finished receipt leaves nothing behind: coming back to its wine, count and invoice number would invite saving it twice.
        clearEntry("The receipt is in stock, but this browser couldn’t clear its entry. Reload this page before starting another.");
      },
      access: (state) => { ++generationRef.current; workingRef.current = null; applyContext(state); },
      done: () => { if (workingRef.current === generation) workingRef.current = null; setBusy(false); },
    });
  }

  /** Discards the cost of a receipt that is not in stock, and opens its row again when it was already frozen for sending. */
  async function abandonCost() {
    const key = cost.record?.state === "prepared" ? cost.record.submission?.operationKey : cost.draft?.attempt?.operationKey, freed = Boolean(key) && legacyPending === null;
    const ok = await cost.abandon();
    if (ok && freed && !delivery.release(key!)) { setRecoveryBlocked(true); setNotice("The unsent cost was discarded, but this browser couldn’t open its row for changes again."); }
    return ok;
  }
  /** A cost that is open for changes again needs its row open too: nothing was sent with it, so nothing is in stock under it. */
  function openCostRow() {
    const key = draftRef.current?.attempt?.operationKey;
    if (key && legacyPending === null && accessActions.current?.cost.isBound() === false && !delivery.release(key)) { setRecoveryBlocked(true); setNotice("This browser couldn’t open the row of this receipt for changes again."); }
  }
  /** Empties the entry form, whatever row it belonged to. Used when its row is gone with the list. */
  function emptyEntry() {
    setAttempt(null); setLookup(null); setRecorded(null); setNotice(null);
    clearEntry("The list is cleared, but this browser couldn’t clear the receipt form. Reload this page before starting another.");
  }
  const costOpen = Boolean(cost.draft) || privateRecord !== null || cost.hasBoundPending;
  /** Saves checked rows of the delivery list, each as its own receipt, through the same steps as `confirm` without a cost. */
  async function saveList(ids: readonly string[], goOn?: () => Promise<boolean>) {
    if (!scope?.actorUserId || recoveryBlocked || costBlocked || costOpen || selectingRef.current || workingRef.current !== null) return;
    const wanted = new Set(ids), rows = delivery.draft?.rows.filter(row => wanted.has(row.id)) ?? [], generation = generationRef.current, run = ++listRun.current, actor = scope.actorUserId;
    workingRef.current = generation;
    const live = () => generation === generationRef.current && workingRef.current === generation && retainedScope.current?.actorUserId === actor
      && retainedScope.current.businessId === scope.businessId && retainedScope.current.venueId === scope.venueId;
    setInteracted(true); setBusy(true); setNotice(null); setRecorded(null); setLookup(null); setListSave({ run, running: true, result: null });
    let result: SaveResult | null = null;
    try {
      result = await saveRows(rows, actor, {
        live, goOn, costElsewhere: key => costElsewhere(scope, key), open: row => delivery.select(row.id), none: row => delivery.changeRows([row.id], zeroDeliveryRow), prepare: delivery.prepare,
        keep: (candidate, submission) => { const kept = preparePendingReceipt(scope, candidate, submission); if (kept) setPending(kept); return kept; },
        send: submission => submitReceipt(scope, submission), release: (row, rechoose) => releaseRow(scope, delivery, row, () => setPending(null), rechoose), acknowledge: (submission, receipt) => { setStockChanges(count => count + 1); return delivery.acknowledge(submission, receipt); },
        complete: kept => { if (!completePendingReceipt(scope, kept)) return false; setPending(null); setAttempt(null); return clearEntry("The receipt is in stock, but this browser couldn’t clear its entry. Reload this page before saving more."); },
        access: state => { ++generationRef.current; workingRef.current = null; applyContext(state); },
      });
      if (result?.stopped?.unkept) setRecoveryBlocked(true);
    } finally {
      if (generation === generationRef.current) { workingRef.current = null; setBusy(false); }
      setListSave(shown => shown?.run === run ? result && { run, running: false, result } : shown);
    }
  }

  /** Opens a row whose request can't be taken as it is, after the person looked at the past receipts. Nothing is sent. */
  function reopenListRow(id: string) {
    const row = delivery.draft?.rows.find(item => item.id === id);
    if (!scope || row?.status !== "prepared" || recoveryBlocked || costBlocked || costOpen || selectingRef.current || workingRef.current !== null) return false;
    setListSave(null);
    if (reopenRow(scope, delivery, row, () => setPending(null))) return true;
    setRecoveryBlocked(true); setNotice("This browser couldn’t open that row for changes. Reload this page before saving more."); return false;
  }

  return {
    listSave, saveList, reopenListRow, resetListSave: () => { if (workingRef.current === null) setListSave(null); }, costOpen, context: access === "checking" ? { kind: "loading" as const } : access === "unavailable" ? { kind: "unavailable" as const } : context, accessSuspended: access !== "verified", retryCheckingAccess: verifyReceivingAccess, query, setQuery: (query: string) => edit({ query, attempt: null }), lookup, attempt,
    packageCount, setPackageCount: (packageCount: string) => edit({ packageCount }), sourceRef, setSourceRef: (sourceRef: string) => edit({ sourceRef }),
    chooseCandidate, chooseAdded, tell,
    getCurrentReview: () => ({ product: draftRef.current?.query ?? "", packageCount: draftRef.current?.packageCount ?? "", sourceRef: draftRef.current?.sourceRef ?? "" }),
    canReviewRow: () => draftRef.current !== null && !pending && !recoveryBlocked && !costBlocked && !selectingRef.current && workingRef.current === null,
    reviewRow: (row: { product: string; packageCount: string; sourceRef: string }) => { edit({ query: row.product, packageCount: row.packageCount, sourceRef: row.sourceRef, attempt: null }); setLookup(null); setRecorded(null); },
    /** Closes the card of the saved receipt. Its entry is already empty, so anything in the form now belongs to the next wine. */
    receiveAnother: () => { setRecorded(null); setNotice(null); },
    clearedList: emptyEntry, stockChanges,
    resolveList: (keep: "saved" | "mine") => { if (workingRef.current !== null || !delivery.resolveOther(keep)) return; setNotice(null); adoptRecovered(); },
    /** Every row of a full list is finished, so the next wine starts a new list. The receipts themselves stay in stock. */
    startNewDelivery: () => { if (workingRef.current === null && !pending && !costBlocked && delivery.clear()) emptyEntry(); },
    cost: { ...cost, abandon: abandonCost, resolveConflict: (keep: "mine" | "theirs") => { const ok = cost.resolveConflict(keep); if (ok) { openCostRow(); setNotice(null); } return ok; }, retryRetention: async () => { const generation = generationRef.current; const saved = await cost.retryRetention(); if (saved && generation === generationRef.current && !cost.isConfirmed()) openCostRow(); if (saved && generation === generationRef.current && draftRef.current && saveReceivingDraft(draftRef.current)) { setRecoveryBlocked(false); setNotice(null); } return saved; } },
    // A search from before the list was loaded belongs to no row of it.
    delivery: { ...delivery, select: (id: string) => workingRef.current === null && delivery.select(id), importText: (text: string) => { const loaded = delivery.importText(text); if (loaded) setLookup(null); return loaded; } }, notice: notice ?? cost.notice ?? delivery.notice, recorded: access !== "verified" || recorded && (() => { try { return "cost" in JSON.parse(recorded.canonicalSubmission) && !cost.canExposePrivate; } catch { return true; } })() ? null : recorded, busy, pending: access === "verified" && (!cost.hasBoundPending || cost.canExposePrivate) ? pending : null, hasBoundPending: cost.hasBoundPending || legacyPending !== null, recoveryBlocked: recoveryBlocked || costBlocked, interacted, selectingKey, search, confirm,
    selectContext: (chosen: PilotScopeView) => loadContext(chosen, true),
    reloadContext: () => loadContext(initialScope),
  };
}

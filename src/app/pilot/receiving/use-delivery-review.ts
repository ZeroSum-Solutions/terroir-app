"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { receivingScopeSchema, type ReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import { confirmDeliveryRow, deliveryDraftSchema, editDeliveryRow, emptyDelivery, isReleasedBy, newDeliveryRow, prepareDeliveryRow, recordDeliveryRow, releaseDeliveryRow, zeroDeliveryRow,
  type DeliveryDraft, type DeliveryPatch, type DeliveryRow, type RowCost } from "@/domains/pilot/receiving/delivery-review";
import { doubtfulRows, importDeliveryList } from "@/domains/pilot/receiving/delivery-import";
import { adoptLegacyPending, deliveryChangedElsewhere, freeRowId, readDeliveryDraftSnapshot, safeDeliverySubmission, saveDeliveryDraftAgainst, type DeliveryDraftSnapshot } from "@/domains/pilot/receiving/delivery-storage";
import type { LookupCandidateView, PilotScopeView, ReceiptSubmission, ReceiptView } from "./receiving-api";
/** The most rows one list can hold. */
const MAX_ROWS = 100;
const CHANGED = "This delivery list was changed in another tab, so your last change isn’t kept yet. Choose which list to keep.";
type Pending = { candidate: LookupCandidateView; submission: ReceiptSubmission } | null;
/** The request as the list may keep it: without its cost, but with the id of the private record that holds it. */
const forList = (pending: NonNullable<Pending>) => ({ candidate: pending.candidate, submission: safeDeliverySubmission(pending.submission), costRecordId: pending.submission.costRecord?.id });
/** `restore` shows a row in the entry form, or empties the form for null; `adopted` when it comes with the list of another tab. It answers false when the browser didn't keep that. */
export function useDeliveryReview(scope: PilotScopeView | null, pending: Pending, restore: (row: DeliveryRow | null, adopted?: boolean) => boolean | void, getBase: () => ReceivingDraft | null) {
  const actor = scope?.actorUserId, business = scope?.businessId, venue = scope?.venueId;
  const identity = actor ? `${actor}:${business}:${venue}` : null;
  const [state, setState] = useState<{ identity: string | null; draft: DeliveryDraft | null; snapshot: DeliveryDraftSnapshot | null; blocked: boolean; notice: string; /** The list another tab saved meanwhile, until the person chose one. */ other?: DeliveryDraftSnapshot | null }>({ identity: null, draft: null, snapshot: null, blocked: true, notice: "" });
  const ref = useRef(state), restoreRef = useRef(restore), pendingRef = useRef(pending), baseRef = useRef(getBase), generation = useRef(0);
  useEffect(() => { restoreRef.current = restore; pendingRef.current = pending; baseRef.current = getBase; });
  const suspended = useRef(false), hidden = useRef<typeof state | null>(null);
  const invalidateGeneration = useCallback(() => { ++generation.current; }, []);
  const update = useCallback((next: typeof state) => { ref.current = next; setState(next); }, []);
  const retain = useCallback((draft: DeliveryDraft, allowReset = false, basis = ref.current.snapshot) => {
    if (suspended.current) return false;
    const saved = basis ? saveDeliveryDraftAgainst(basis, draft, undefined, allowReset) : null;
    let other: DeliveryDraftSnapshot | null = null;
    if (!saved && basis && deliveryChangedElsewhere(basis)) try { other = readDeliveryDraftSnapshot(draft.scope, () => crypto.randomUUID()); } catch { /* Unreadable: said as a browser that can't keep the list. */ }
    update({ ...ref.current, draft, snapshot: saved ?? basis, blocked: !saved, other, notice: saved ? "" : other ? CHANGED : "This browser couldn’t keep your delivery entries, so nothing can be saved or changed yet." }); return saved !== null;
  }, [update]);
  useEffect(() => {
    const epoch = ++generation.current; suspended.current = false; hidden.current = null;
    void Promise.resolve().then(() => {
      if (epoch !== generation.current) return;
      update({ identity, draft: null, snapshot: null, blocked: true, notice: "" });
      if (!actor || !business || !venue) return;
      try {
        const partition = receivingScopeSchema.parse({ actorUserId: actor, businessId: business, venueId: venue });
        const snapshot = readDeliveryDraftSnapshot(partition, () => crypto.randomUUID());
        let draft = snapshot.value;
        if (pendingRef.current) draft = adoptLegacyPending(draft, forList(pendingRef.current));
        // A tick from before this row was in doubt says nothing about the doubt, so its numbers are looked at again.
        const doubts = doubtfulRows(draft), unsure = (row: DeliveryRow) => row.status === "review" && row.confirmedRevision !== null && doubts.has(row.sourceRow);
        if (draft.rows.some(unsure)) draft = { ...draft, rows: draft.rows.map(row => unsure(row) ? { ...row, confirmedRevision: null } : row) };
        const base = baseRef.current();
        if (!draft.rows.length && !pendingRef.current && base?.attempt) {
          const row = { ...newDeliveryRow(base.attempt.operationKey, 1, base.query, base.sourceRef), accepted: base.packageCount,
            candidate: base.attempt.candidate, operationKey: base.attempt.operationKey,
            legacyReview: { product: base.query, packageCount: base.packageCount, sourceRef: base.sourceRef } };
          draft = { ...draft, rows: [row], activeRowId: row.id };
        }
        if (!retain(draft, false, snapshot)) return;
        const selected = draft.rows.find(row => row.id === draft.activeRowId);
        if (selected) restoreRef.current(selected);
      } catch { update({ identity, draft: null, snapshot: null, blocked: true, notice: "Your saved delivery entries can’t be read. They haven’t been replaced." }); }
    });
    return invalidateGeneration;
  }, [identity, actor, business, venue, retain, update, invalidateGeneration]);
  useEffect(() => {
    if (!pending) return;
    const epoch = generation.current;
    void Promise.resolve().then(() => {
      if (suspended.current || epoch !== generation.current || ref.current.identity !== identity || !ref.current.draft || ref.current.blocked) return;
      try {
        const draft = adoptLegacyPending(ref.current.draft, forList(pending));
        if (draft !== ref.current.draft) retain(draft);
      } catch { update({ ...ref.current, blocked: true, notice: "The saved receipt doesn’t match its row in the list. Send the saved receipt again and don’t change its numbers." }); }
    });
  }, [pending, identity, retain, update]);
  useEffect(() => {
    // Nothing loaded means nothing to lose: a screen that could not open must not hold the menu.
    const guard = (event: Event) => { if (ref.current.draft && (suspended.current || ref.current.blocked)) event.preventDefault(); };
    const clear = (event: Event) => {
      ++generation.current;
      if (isPilotVisibilityCheck(event)) {
        hidden.current ??= ref.current; suspended.current = true;
        setState({ identity: null, draft: null, snapshot: null, blocked: true, notice: "" });
      } else { suspended.current = false; hidden.current = null; update({ identity: null, draft: null, snapshot: null, blocked: true, notice: "" }); }
    };
    const unload = (event: BeforeUnloadEvent) => { if (ref.current.draft && (suspended.current || ref.current.blocked)) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", unload); window.addEventListener("terroir:workspace-navigation", guard); window.addEventListener("terroir:session-changed", clear);
    return () => { window.removeEventListener("beforeunload", unload); window.removeEventListener("terroir:workspace-navigation", guard); window.removeEventListener("terroir:session-changed", clear); };
  }, [update]);
  const live = state.identity === identity && identity !== null ? state : { ...state, draft: null, other: null, blocked: true };
  const list = live.draft, doubts = useMemo(() => list ? doubtfulRows(list) : new Map<number, string>(), [list]);
  function current() { const value = ref.current; if (suspended.current || value.identity !== identity || value.blocked || !value.draft) throw new Error("delivery_unavailable"); return value.draft; }
  function changeRow(row: DeliveryRow) { const draft = current(); return retain({ ...draft, rows: draft.rows.map(item => item.id === row.id ? row : item) }); }
  function active() { const draft = current(); return draft.rows.find(row => row.id === draft.activeRowId) ?? null; }
  function bind(candidate: LookupCandidateView, operationKey: string, product: string, accepted: string, sourceRef: string) {
    try {
      let draft = current(), row = draft.rows.find(item => item.id === draft.activeRowId);
      if (!row) {
        if (draft.rows.length >= MAX_ROWS || draft.kind === "csv") throw new Error("delivery_select_source_row");
        row = newDeliveryRow(freeRowId(draft, operationKey, () => crypto.randomUUID()), draft.rows.length + 1, product, sourceRef); draft = { ...draft, activeRowId: row.id, rows: [...draft.rows, row] };
      }
      const next = editDeliveryRow(row, { candidate, operationKey, product, accepted: row.accepted || accepted, sourceRef });
      return retain({ ...draft, rows: draft.rows.map(item => item.id === next.id ? next : item) });
    } catch { return false; }
  }
  function edit(patch: DeliveryPatch) {
    try {
      const row = active(); if (!row) return false;
      const next = editDeliveryRow(row, patch); if (!changeRow(next)) return false;
      // A substitution took the wine away, so the entry form must stop showing it too.
      return row.candidate === null || next.candidate !== null || patch.candidate !== undefined || restoreRef.current(next) !== false;
    } catch { return false; }
  }
  function select(id: string) {
    try { const draft = current(); if (draft.rows.some(row => row.status === "prepared" || row.status === "legacy_pending")) return false;
      const row = draft.rows.find(item => item.id === id); if (!row || row.status !== "review") return false;
      if (!retain({ ...draft, activeRowId: id })) { update({ ...ref.current, draft }); return false; }
      return restoreRef.current(row) !== false;
    } catch { return false; }
  }
  function prepare(submission: ReceiptSubmission, cost?: RowCost) { try { const row = current().rows.find(item => item.operationKey === submission.operationKey); return row ? changeRow(prepareDeliveryRow(row, safeDeliverySubmission(submission), cost)) : false; } catch { return false; } }
  /** Opens the row that was frozen for this abandoned cost. True also when no row was; false when that couldn't be kept. */
  function release(abandonedCostId: string) {
    try { const row = current().rows.find(item => isReleasedBy(item, abandonedCostId)); if (!row) return true; return changeRow(releaseDeliveryRow(row)); } catch { return false; }
  }
  function acknowledge(submission: ReceiptSubmission, receipt: ReceiptView) {
    try { const draft = current(), row = draft.rows.find(item => item.operationKey === submission.operationKey); if (!row) return false;
      return retain({ ...draft, rows: draft.rows.map(item => item.id === row.id ? recordDeliveryRow(row, safeDeliverySubmission(submission), receipt.receipt) : item), activeRowId: null });
    } catch { return false; }
  }
  /** Changes many rows at once and keeps them in one write. A row changed here leaves the entry form, so it has one editor at a time. */
  function changeRows(ids: readonly string[], change: (row: DeliveryRow) => DeliveryRow) {
    try {
      const draft = current(), wanted = new Set(ids), rows = draft.rows.map(row => wanted.has(row.id) ? change(row) : row);
      if (rows.every((row, index) => row === draft.rows[index])) return true;
      const closes = rows.some((row, index) => row.id === draft.activeRowId && row !== draft.rows[index]);
      if (!retain({ ...draft, rows, activeRowId: closes ? null : draft.activeRowId })) return false;
      return !closes || restoreRef.current(null) !== false;
    } catch { return false; }
  }
  /**
   * Gives a receipt that came back from the server its row, so that it can be checked and saved here. The row for it is
   * opened when the list has one; otherwise a new, unchecked row is added and every other row stays as it is.
   * "later" means the list isn't on the screen yet.
   */
  function adoptReview(receipt: ReceivingDraft, costRecordId: string): "open" | "later" | "refused" {
    if (!receipt.attempt) return "open";
    let draft: DeliveryDraft; try { draft = current(); } catch { return "later"; }
    try {
      const { candidate, operationKey } = receipt.attempt, existing = draft.rows.find(row => row.operationKey === operationKey);
      // Frozen for this very cost, and then the page closed. It is sent again with it, or opens when the cost is discarded.
      if (existing?.status === "prepared" && existing.costRecordId === costRecordId) return "open";
      if (draft.rows.some(row => row.status === "prepared" || row.status === "legacy_pending") || existing && existing.status !== "review"
        || !existing && (draft.kind === "csv" || draft.rows.length >= MAX_ROWS)) { if (draft.activeRowId && draft.activeRowId !== existing?.id) retain({ ...draft, activeRowId: null }); return "refused"; }
      const sourceRow = Math.max(0, ...draft.rows.map(row => row.sourceRow)) + 1;
      const row = editDeliveryRow(existing ?? newDeliveryRow(freeRowId(draft, operationKey, () => crypto.randomUUID()), sourceRow, receipt.query, receipt.sourceRef),
        { product: receipt.query, accepted: receipt.packageCount, sourceRef: receipt.sourceRef, candidate, operationKey });
      return retain({ ...draft, activeRowId: row.id, rows: existing ? draft.rows.map(item => item.id === row.id ? row : item) : [...draft.rows, row] }) ? "open" : "refused";
    } catch { return "refused"; }
  }
  /** The person's answer when another tab changed the list too. False when the stored list changed once more, or holds saved receipts that these changes would undo. */
  function resolveOther(keep: "saved" | "mine") {
    const { other, draft: mine } = ref.current;
    if (suspended.current || ref.current.identity !== identity || !other || !mine) return false;
    if (deliveryChangedElsewhere(other)) {
      try { update({ ...ref.current, other: readDeliveryDraftSnapshot(mine.scope, () => crypto.randomUUID()), notice: "The list was changed in the other tab again. Look at both lists once more." }); } catch { /* The choice stays open. */ }
      return false;
    }
    let next = mine;
    if (keep === "saved") {
      next = other.value;
      // A receipt this tab is still sending must stay in the list, whatever the other tab saved.
      if (pendingRef.current) try { next = adoptLegacyPending(next, forList(pendingRef.current)); } catch {
        const first = next.rows.find(row => row.status === "prepared" || row.status === "legacy_pending");
        update({ ...ref.current, notice: `The receipt sent from here has no answer yet, and the saved list is waiting for one too${first ? `: row ${first.sourceRow}, ${first.product}` : ""}. Finish that one in the other tab first, then choose again.` }); return false;
      }
    }
    const kept = next === other.value ? other : saveDeliveryDraftAgainst(other, next);
    if (!kept) { update({ ...ref.current, notice: "The other tab already saved receipts of this list, so your list can’t replace it. Use the saved list." }); return false; }
    update({ ...ref.current, draft: next, snapshot: kept, blocked: false, other: null, notice: "" });
    // A receipt that still has to be sent again stays in the form, also when its row was already marked as saved.
    const sending = pendingRef.current?.submission.operationKey;
    return restoreRef.current(next.rows.find(row => sending !== undefined && row.operationKey === sending) ?? next.rows.find(row => row.id === next.activeRowId) ?? null, keep === "saved") !== false;
  }
  /** Clears the list on the screen. A list another tab changed meanwhile was never looked at here, so it is shown instead of cleared. */
  function clear() {
    try {
      const draft = current(); if (draft.rows.some(row => ["prepared", "legacy_pending"].includes(row.status))) return false;
      if (retain(emptyDelivery(draft.scope), true)) return true;
      const { other } = ref.current; if (!other) { update({ ...ref.current, draft }); return false; }
      update({ ...ref.current, draft: other.value, snapshot: other, blocked: false, other: null, notice: "The list was changed in another tab, so it wasn’t cleared. This is the list as it is now. Clear it again if you still want to." });
      restoreRef.current(other.value.rows.find(row => row.id === other.value.activeRowId) ?? null, true); return false;
    } catch { return false; }
  }
  function resumeAccess() {
    const saved = hidden.current;
    if (!suspended.current) return;
    if (!saved || saved.identity !== identity) return;
    ++generation.current; suspended.current = false; hidden.current = null; update(saved);
  }
  function purgeAccess() { ++generation.current; suspended.current = false; hidden.current = null; update({ identity: null, draft: null, snapshot: null, blocked: true, notice: "" }); }
  return { ...live, resumeAccess, purgeAccess, canLeave: () => !(ref.current.draft && (suspended.current || ref.current.blocked)), row: live.draft?.rows.find(row => row.id === live.draft?.activeRowId) ?? null,
    /** A pasted list is open but no row is chosen, so a wine has nowhere to go. */
    /** Why the number of an unsent row may not be bottles, or null. */
    doubt: (row: DeliveryRow) => row.status === "review" ? doubts.get(row.sourceRow) ?? null : null,
    needsRow: live.draft?.kind === "csv" && !live.draft.rows.some(row => row.id === live.draft?.activeRowId), bind, edit, select, adoptReview, resolveOther,
    /** Every row a hand-made list can hold is used, so another wine has no place in it. */
    full: live.draft?.kind === "manual" && live.draft.rows.length >= MAX_ROWS && live.draft.activeRowId === null,
    /** True while the last change is held up by another tab's, not by a browser that can't keep it. */
    changedElsewhere: () => Boolean(ref.current.other),
    /** Another tab saved over the list, or cleared it, since this one last read it. */
    isStale: () => ref.current.snapshot !== null && deliveryChangedElsewhere(ref.current.snapshot),
    /** Read now, not at the last render: the list is loaded and its last change is kept. */
    isReady: () => !suspended.current && ref.current.identity === identity && !ref.current.blocked && ref.current.draft !== null, changeRows, prepare, release, acknowledge,
    /** The rows as they were last kept, also while a save is running and the screen has not caught up. */
    keptRows: () => ref.current.draft?.rows ?? [],
    confirm: () => { try { const row = active(); return row ? changeRow(confirmDeliveryRow(row)) : false; } catch { return false; } },
    zero: () => { try { const draft = current(), row = active(); return row ? retain({ ...draft, activeRowId: null, rows: draft.rows.map(item => item.id === row.id ? zeroDeliveryRow(row) : item) }) : false; } catch { return false; } },
    importText: (text: string) => { try { const draft = current(); if (draft.rows.length) return false; return retain(importDeliveryList(draft.scope, text, () => crypto.randomUUID())); } catch { if (!suspended.current) update({ ...ref.current, notice: "Check the column names and row values, then load the list again." }); return false; } },
    clear,
    retryRetention: () => { if (suspended.current) return false; const draft = ref.current.draft; return draft ? retain(deliveryDraftSchema.parse(draft)) : false; },
  };
}

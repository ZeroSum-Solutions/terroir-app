"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { receivingScopeSchema, receivingStorage, scopeStorageKey, type ReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import { confirmDeliveryRow, deliveryDraftSchema, editDeliveryRow, emptyDelivery, newDeliveryRow, prepareDeliveryRow, rechooseDeliveryRow, recordDeliveryRow, releaseDeliveryRow, zeroDeliveryRow,
  type DeliveryDraft, type DeliveryPatch, type DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { importDeliveryList } from "@/domains/pilot/receiving/delivery-import";
import { adoptLegacyPending, readDeliveryDraftSnapshot, safeDeliverySubmission, saveDeliveryDraftAgainst, type DeliveryDraftSnapshot } from "@/domains/pilot/receiving/delivery-storage";
import { isRefusedReceipt } from "./pending-receipt";
import type { LookupCandidateView, PilotScopeView, ReceiptSubmission, ReceiptView } from "./receiving-api";
type Pending = { candidate: LookupCandidateView; submission: ReceiptSubmission } | null;
/** Gives the list a row for the request that waits, unless the server refused it since this page read it: then nothing waits. */
function adopt(draft: DeliveryDraft, pending: NonNullable<Pending>) {
  return isRefusedReceipt(draft.scope, pending.submission.operationKey) ? draft : adoptLegacyPending(draft, { ...pending, submission: safeDeliverySubmission(pending.submission) });
}
/** `restore` shows a row in the entry form, or empties the form for null. It answers false when the browser didn't keep that. */
export function useDeliveryReview(scope: PilotScopeView | null, pending: Pending, restore: (row: DeliveryRow | null) => boolean | void, getBase: () => ReceivingDraft | null) {
  const actor = scope?.actorUserId, business = scope?.businessId, venue = scope?.venueId;
  const identity = actor ? `${actor}:${business}:${venue}` : null;
  const [state, setState] = useState<{ identity: string | null; draft: DeliveryDraft | null; snapshot: DeliveryDraftSnapshot | null; blocked: boolean; notice: string }>({ identity: null, draft: null, snapshot: null, blocked: true, notice: "" });
  const ref = useRef(state), restoreRef = useRef(restore), pendingRef = useRef(pending), baseRef = useRef(getBase), generation = useRef(0);
  useEffect(() => { restoreRef.current = restore; pendingRef.current = pending; baseRef.current = getBase; });
  const suspended = useRef(false), hidden = useRef<typeof state | null>(null);
  const invalidateGeneration = useCallback(() => { ++generation.current; }, []);
  /** Entries could be lost only when the list holds a row. An empty list that couldn't be kept has nothing to lose, so it never holds the menu. */
  const holds = () => Boolean(ref.current.draft?.rows.length && (suspended.current || ref.current.blocked));
  const update = useCallback((next: typeof state) => { ref.current = next; setState(next); }, []);
  const retain = useCallback((draft: DeliveryDraft, allowReset = false, basis = ref.current.snapshot) => {
    if (suspended.current) return false;
    const saved = basis ? saveDeliveryDraftAgainst(basis, draft, undefined, allowReset) : null;
    update({ ...ref.current, draft, snapshot: saved ?? basis, blocked: !saved, notice: saved ? "" : "This browser couldn’t keep your delivery entries, so nothing can be saved or changed yet." }); return saved !== null;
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
        // A row still waiting under a refused key can't be sent any more. The tab that got the refusal didn't open it, so it opens here.
        let draft: DeliveryDraft = { ...snapshot.value, rows: snapshot.value.rows.map(row => row.status === "prepared" && row.operationKey && isRefusedReceipt(partition, row.operationKey) ? rechooseDeliveryRow(row) : row) };
        if (pendingRef.current) draft = adopt(draft, pendingRef.current);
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
        const draft = adopt(ref.current.draft, pending);
        if (draft !== ref.current.draft) retain(draft);
      } catch { update({ ...ref.current, blocked: true, notice: "The saved receipt doesn’t match its row in the list. Send the saved receipt again and don’t change its numbers." }); }
    });
  }, [pending, identity, retain, update]);
  useEffect(() => {
    // Nothing loaded means nothing to lose: a screen that could not open must not hold the menu.
    const guard = (event: Event) => { if (holds()) event.preventDefault(); };
    const clear = (event: Event) => {
      ++generation.current;
      if (isPilotVisibilityCheck(event)) {
        hidden.current ??= ref.current; suspended.current = true;
        setState({ identity: null, draft: null, snapshot: null, blocked: true, notice: "" });
      } else { suspended.current = false; hidden.current = null; update({ identity: null, draft: null, snapshot: null, blocked: true, notice: "" }); }
    };
    const unload = (event: BeforeUnloadEvent) => { if (holds()) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", unload); window.addEventListener("terroir:workspace-navigation", guard); window.addEventListener("terroir:session-changed", clear);
    return () => { window.removeEventListener("beforeunload", unload); window.removeEventListener("terroir:workspace-navigation", guard); window.removeEventListener("terroir:session-changed", clear); };
  }, [update]);
  const live = state.identity === identity && identity !== null ? state : { ...state, draft: null, blocked: true };
  function current() { const value = ref.current; if (suspended.current || value.identity !== identity || value.blocked || !value.draft) throw new Error("delivery_unavailable"); return value.draft; }
  function changeRow(row: DeliveryRow) { const draft = current(); return retain({ ...draft, rows: draft.rows.map(item => item.id === row.id ? row : item) }); }
  function active() { const draft = current(); return draft.rows.find(row => row.id === draft.activeRowId) ?? null; }
  function bind(candidate: LookupCandidateView, operationKey: string, product: string, accepted: string, sourceRef: string) {
    try {
      let draft = current(), row = draft.rows.find(item => item.id === draft.activeRowId);
      if (!row) {
        if (draft.rows.length >= 100 || draft.kind === "csv") throw new Error("delivery_select_source_row");
        row = newDeliveryRow(operationKey, draft.rows.length + 1, product, sourceRef); draft = { ...draft, activeRowId: row.id, rows: [...draft.rows, row] };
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
  /** Opens a prepared row for changes in one write, without the wine and key that were refused, and shows it in the entry form. */
  function rechoose(id: string) {
    try { const draft = current(), row = draft.rows.find(item => item.id === id); if (!row) return false;
      const next = rechooseDeliveryRow(row);
      if (!retain({ ...draft, activeRowId: id, rows: draft.rows.map(item => item.id === id ? next : item) })) { update({ ...ref.current, draft }); return false; }
      return restoreRef.current(next) !== false;
    } catch { return false; }
  }
  function prepare(submission: ReceiptSubmission) { try { const row = current().rows.find(item => item.operationKey === submission.operationKey); return row ? changeRow(prepareDeliveryRow(row, safeDeliverySubmission(submission))) : false; } catch { return false; } }
  /** True when nothing needed releasing or the released row was retained; false when retention failed. */
  function release(operationKey: string) {
    try { const draft = current(), row = draft.rows.find(item => item.operationKey === operationKey); if (!row || row.status !== "prepared" && row.status !== "legacy_pending") return true;
      // A list keeps 100 rows, and only a row restored with its request may be the 101st. Once opened it has no place left, so it leaves the list.
      // That only applies when the ordinary release would not fit: another saved restored request may already make room.
      const opened = { ...draft, rows: draft.rows.map(item => item.id === row.id ? releaseDeliveryRow(row) : item) };
      if (draft.rows.length > 100 && !deliveryDraftSchema.safeParse(opened).success) { const here = draft.activeRowId === row.id;
        return retain({ ...draft, activeRowId: here ? null : draft.activeRowId, rows: draft.rows.filter(item => item.id !== row.id) }) && (!here || restoreRef.current(null) !== false); }
      return changeRow(releaseDeliveryRow(row)); } catch { return false; }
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
  function resumeAccess() {
    const saved = hidden.current;
    if (!suspended.current) return;
    if (!saved || saved.identity !== identity) return;
    ++generation.current; suspended.current = false; hidden.current = null; update(saved);
  }
  function purgeAccess() { ++generation.current; suspended.current = false; hidden.current = null; update({ identity: null, draft: null, snapshot: null, blocked: true, notice: "" }); }
  return { ...live, resumeAccess, purgeAccess, canLeave: () => !holds(), row: live.draft?.rows.find(row => row.id === live.draft?.activeRowId) ?? null,
    /** The list holds as many rows as it keeps and none is chosen, so another wine has nowhere to go. */
    listFull: Boolean(live.draft && live.draft.rows.length >= 100 && !live.draft.rows.some(row => row.id === live.draft?.activeRowId)),
    /** A pasted list is open but no row is chosen, so a wine has nowhere to go. */
    needsRow: live.draft?.kind === "csv" && !live.draft.rows.some(row => row.id === live.draft?.activeRowId), bind, edit, select, rechoose, changeRows, prepare, release, acknowledge,
    /** The rows as they were last kept, also while a save is running and the screen has not caught up. */
    keptRows: () => ref.current.draft?.rows ?? [],
    /** True when the kept list is no longer the one this window read, so no change made from here can be kept until the page is reloaded. */
    stale: () => { const basis = ref.current.snapshot; try { return basis !== null && receivingStorage()?.getItem(scopeStorageKey(basis.value.scope, "delivery")) !== basis.raw; } catch { return false; } },
    confirm: () => { try { const row = active(); return row ? changeRow(confirmDeliveryRow(row)) : false; } catch { return false; } },
    zero: () => { try { const draft = current(), row = active(); return row ? retain({ ...draft, activeRowId: null, rows: draft.rows.map(item => item.id === row.id ? zeroDeliveryRow(row) : item) }) : false; } catch { return false; } },
    importText: (text: string) => { try { const draft = current(); if (draft.rows.length) return false; return retain(importDeliveryList(draft.scope, text, () => crypto.randomUUID())); } catch { if (!suspended.current) update({ ...ref.current, notice: "Check the column names and row values, then load the list again." }); return false; } },
    clear: () => { try { const draft = current(); if (draft.rows.some(row => ["prepared", "legacy_pending"].includes(row.status))) return false;
      if (!retain(emptyDelivery(draft.scope), true)) { update({ ...ref.current, draft }); return false; } return true;
    } catch { return false; } },
    retryRetention: () => { if (suspended.current) return false; const draft = ref.current.draft; return draft ? retain(deliveryDraftSchema.parse(draft)) : false; },
  };
}

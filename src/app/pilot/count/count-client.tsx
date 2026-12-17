"use client";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import { useWorkspaceAccess } from "../service/workspace-access";
import styles from "../service/pilot-flow.module.css";

import Link from "next/link";
import { CountSlicePlanner } from "./count-slice-planner";
import { bindCountPlanSession, matchingCountSlice, readCountPlan, resolveCountPlanSession, resolveRejectedCountSlice } from "@/domains/custody/count-plan-recovery";
import type { ExactCountSelector } from "@/domains/custody/count-selector";
import {canonicalPhysicalRequest,type PhysicalRequest } from "@/domains/custody/physical-request";
import {countRequestFromForm,countRequestMatchesForm,readCountConflictSnapshot,countConflictSnapshotCurrent,type CountConflictSnapshot} from "@/domains/custody/count-attempt";
import {captureFrozenCountPrestate,recoverFrozenCount} from "./count-frozen-recovery";
import {useCountObservations} from "./use-count-observations";
import { PosPanel } from "./pos-panel";
import { CountObservationFields, INPUT, countTails } from "./count-observation-fields";
import { CountRecentStrip } from "./count-fast-entry-controls";
import { recordRecentCountEntry, type RecentCountEntry } from "./count-fast-entry";
import { CountEndSummary, CountPlaceGroup, CountWalkControls } from "./count-walk-summary"; import { groupWalkByPlace, summarizeCountWalk } from "./count-walk";
import { countLines, countProgress, filterCountLines, readCountReviews, readCountReviewSnapshot, retainCountReviewSnapshot, countReviewKey, type CountLine, type CountView } from "./count-progress";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { startTransition, useCallback, useEffect, useRef, useState, useMemo, useLayoutEffect } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import { countSessionSchema } from "@/domains/custody/count-session";
import { clearCountForm, freshCountForm, readCountForm, readCountFormSnapshot, readCountRecoverySnapshot, saveCountFormAgainst, countFormKey, countLotTargetKey, isCountSessionRetired, retireCountSession, type CountForm } from "@/domains/custody/count-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { StockWorkspaceLoader } from "../service/stock-workspace";
import { OperationRecovery } from "../service/operation-recovery";
import { scopeQuery, type VenueSelection } from "../service/physical-client-api";
import { operationStorage, usePhysicalOperation } from "../service/use-physical-operation";

function wholeTarget(value: string | undefined): number {
  if (value === undefined || !/^[0-9]{1,10}$/.test(value)) throw new Error("invalid_target");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error("invalid_target");
  return parsed;
}
function difference(value: string | undefined, expected: number): string {
  try { return String(wholeTarget(value) - expected); } catch { return "Enter a whole count"; }
}
function recoveryMessage(error: unknown): string {
  return error instanceof Error && error.message === "ambiguous_legacy_count_locations"
    ? "This older count stores one value for a lot held in multiple places. Its original observations remain unchanged; recovery needs separate location counts. No count can submit."
    : "The retained count form or cutoff could not be recovered. Its original bytes remain unchanged. No count can submit.";
}
export function CountClient({ initialScope }: { initialScope?: VenueSelection }) {
  return <StockWorkspaceLoader initialScope={initialScope} preserveOnRefresh>{(data, refresh, readState) => <CountWorkspace data={data} refresh={refresh} readState={readState} />}</StockWorkspaceLoader>;
}
function CountWorkspace({ data, refresh, readState }: { data: StockWorkspace; refresh: () => void; readState: AvailabilityReadState }) {
  const accessCurrent = useWorkspaceAccess();
  const { actorId, tenantId, venueId } = data.scope;
  const scope = useMemo(() => ({ actorId, tenantId, venueId }), [actorId, tenantId, venueId]);
  const planRaw = useRef<string | null>(null);
  const editEpoch = useRef(0);
  const {form,formToken,setForm,reviews,reviewToken,setReviews}=useCountObservations();
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [retired, setRetired] = useState(false);
  const generation=useRef(0),activeIdentity=useRef<string|null>(null);
  const [mountedGeneration,setMountedGeneration]=useState(0);
  const identityKey=`${data.actorUserId}:${actorId}:${tenantId}:${venueId}`;
  useLayoutEffect(()=>{generation.current++;activeIdentity.current=identityKey;const epoch=generation.current;startTransition(()=>setMountedGeneration(epoch));return()=>{generation.current++;activeIdentity.current=null;};},[identityKey]);
  const [archiveGate,setArchiveGate]=useState<{binding:string|null;state:"unverified"|"absent"|"present"|"error";snapshot?:CountConflictSnapshot}>({binding:null,state:"unverified"});
  const retainedRaw = useRef<string | null>(null);
  const restoreConfirmed = useRef(true);
  const reviewToInvalidate = useRef<string | null>(null);
  const [reviewsReady, setReviewsReady] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [place, setPlace] = useState("");
  const [view, setView] = useState<CountView>("all");
  const [notice, setNotice] = useState<{ message: string; tone: "risk" | "retained" }>({ message: "", tone: "retained" });
  const [recent, setRecent] = useState<{ sessionId: string; entries: RecentCountEntry[] }>({ sessionId: "", entries: [] });
  const operation = usePhysicalOperation(data, "count", refresh);
  const unsupportedForm = form?.session.lots.some(lot => lot.packageCount > 1000) ?? false;
  const countAttempt=operation.journal?.request.action==="count"?operation.journal.request:null;
  const attemptMismatch=!!countAttempt&&!!form&&!countRequestMatchesForm(form,countAttempt);
  const archiveBinding=form&&countAttempt?JSON.stringify([data.actorUserId,scope,form.session,canonicalPhysicalRequest(countAttempt)]):null;
  const archiveBlocked=archiveBinding!==null&&(archiveGate.binding!==archiveBinding||archiveGate.state==="unverified"||archiveGate.state==="error");
  const conflictingForm=archiveGate.binding===archiveBinding&&archiveGate.state==="present"?archiveGate.snapshot?.form:null;
  const identityCurrent=useCallback((epoch:number)=>accessCurrent()&&readState==="current"&&epoch===generation.current&&activeIdentity.current===identityKey&&(!form||form.actorUserId===data.actorUserId&&JSON.stringify(form.session.scope)===JSON.stringify(scope)),[form,data.actorUserId,scope,identityKey,accessCurrent,readState]);
  function archiveCurrent(epoch=generation.current){
    if(!identityCurrent(epoch))return false;if(archiveBinding===null)return true;
    try{if(archiveBlocked||!archiveGate.snapshot||!countConflictSnapshotCurrent(operationStorage(),archiveGate.snapshot,()=>identityCurrent(epoch)))throw new Error("archive_unverified");return true;}
    catch{if(identityCurrent(epoch))setArchiveGate({binding:archiveBinding,state:"error"});return false;}
  }
  const locked = readState !== "current" || operation.busy || operation.pending || operation.blocked || storageBlocked || retired || unsupportedForm || attemptMismatch || archiveBlocked;
  const reviewLocked=readState!=="current"||operation.busy||operation.blocked||storageBlocked||retired||unsupportedForm||attemptMismatch||archiveBlocked;
  const recorded = !archiveBlocked && operation.journal?.status === "confirmed" && !!countAttempt && countRequestMatchesForm(form,countAttempt);
  const currentFormRetained = useCallback(() => {
    if (!form) return false;
    try { const current = readCountFormSnapshot(operationStorage(), data.actorUserId, scope); return current.raw === retainedRaw.current && JSON.stringify(current.form) === JSON.stringify(form); }
    catch { return false; }
  }, [form, data.actorUserId, scope,identityCurrent,setReviews]);
  function currentFormEditableRetained() {
    try { return !!form && currentFormRetained() && !isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId); }
    catch { return false; }
  }
  useEffect(() => {
    try {
      const saved = readCountRecoverySnapshot(operationStorage(), data.actorUserId, scope);
      retainedRaw.current = saved.raw;
      planRaw.current = readCountPlan(operationStorage(), data.actorUserId, scope).raw;
      startTransition(() => {
        setForm(saved.form,saved.raw); setRetired(saved.retired); setStorageBlocked(false);
        if (saved.retired) setNotice({ message: "This cutoff is retired. Its retained observations are read-only. Remove the retired form explicitly to choose a new cutoff.", tone: "risk" });
      });
    } catch (error) {
      restoreConfirmed.current = false;
      startTransition(() => { setStorageBlocked(true); setNotice({ message: recoveryMessage(error), tone: "risk" }); });
    }
  }, [data.actorUserId, scope,setForm]);
  useEffect(() => {
    const journal = operation.journal;
    if (!accessCurrent() || readState !== "current" || storageBlocked || journal?.status !== "confirmed" || journal.request.action !== "begin_count") return;
    const session = countSessionSchema.safeParse(journal.receipt);
    if (!session.success) return;
    try {
      const storage = operationStorage();
      const existing = readCountRecoverySnapshot(storage, data.actorUserId, scope);
      if (existing.form) {
        if (existing.retired) {
          if (!form) retainedRaw.current = existing.raw;
          startTransition(() => { if (!form) setForm(existing.form,existing.raw); setRetired(true); setNotice({ message: "This cutoff is retired. Its retained observations are read-only. Remove the retired form explicitly to choose a new cutoff.", tone: "risk" }); });
          return;
        }
        if (existing.form.session.sessionId !== session.data.sessionId) {
          startTransition(() => { setStorageBlocked(true); setNotice({ message: "Another count cutoff remains retained. Reload to recover it; this receipt cannot replace its observations.", tone: "risk" }); });
        } else if (!form) {
          retainedRaw.current = existing.raw;
          startTransition(() => setForm(existing.form,existing.raw));
        }
        return;
      }
      if (form) {
        startTransition(() => { setStorageBlocked(true); setNotice({ message: "This count changed in another tab. Keep your current observations open; no cutoff will replace them.", tone: "risk" }); });
        return;
      }
      if (isCountSessionRetired(storage, data.actorUserId, scope, session.data.sessionId)) return;
      if (session.data.lots.some(lot => lot.packageCount > 1000)) {
        startTransition(() => setNotice({ message: "The server cutoff includes a place above 1000 sealed packages. This count cannot be edited or recorded. Choose a supported lot for a new cutoff; the receipt remains retained.", tone: "risk" }));
        return;
      }
      if (!restoreConfirmed.current) return;
      if (session.data.version === 2) planRaw.current = bindCountPlanSession(storage, data.actorUserId, scope, session.data) ?? null;
      const next = freshCountForm(data.actorUserId, session.data);
      const saved = saveCountFormAgainst(storage, next, null);
      retainedRaw.current = saved ? JSON.stringify(next) : null;
      startTransition(() => {
        setForm(next,saved?JSON.stringify(next):null);
        if (!saved) { setStorageBlocked(true); setNotice({ message: "The count snapshot could not be retained. No count can submit. Keep this tab open and retry storage.", tone: "risk" }); }
      });
    } catch (error) {
      startTransition(() => { setStorageBlocked(true); setNotice({ message: recoveryMessage(error), tone: "risk" }); });
    }
  }, [operation.journal, data.actorUserId, scope, form, storageBlocked,setForm,accessCurrent,readState]);
  useEffect(()=>{
    const epoch=generation.current;
    if(!form||!countAttempt||!identityCurrent(epoch))return;
    try{const token=readCountConflictSnapshot(operationStorage(),form,countAttempt);if(!identityCurrent(epoch))return;startTransition(()=>setArchiveGate({binding:archiveBinding,state:token.raw===null?"absent":"present",snapshot:token}));}
    catch{if(identityCurrent(epoch))startTransition(()=>setArchiveGate({binding:archiveBinding,state:"error"}));}
  },[form,countAttempt,data.actorUserId,scope,archiveBinding,identityCurrent]);
  function retryReadingArchive(){
    const epoch=generation.current;if(!form||!countAttempt||!identityCurrent(epoch))return;
    try{const token=readCountConflictSnapshot(operationStorage(),form,countAttempt);if(!identityCurrent(epoch))return;setArchiveGate({binding:archiveBinding,state:token.raw===null?"absent":"present",snapshot:token});setNotice({message:"Preserved observations verified without writing or removing either form.",tone:"retained"});}
    catch{if(identityCurrent(epoch)){setArchiveGate({binding:archiveBinding,state:"error"});setNotice({message:"Preserved observations still cannot be verified. Their retained bytes remain unchanged.",tone:"risk"});}}
  }
  useEffect(() => {
    if (!form || recorded) return;
    const guard = (event: BeforeUnloadEvent) => { if (!currentFormRetained()) event.preventDefault(); };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [form, recorded, currentFormRetained]);
  useEffect(() => {
    const guard = (event: Event) => { if (form && !currentFormRetained()) { event.preventDefault(); setNotice({ message: "Keep this tab open until its unsaved count observations can be retained.", tone: "risk" }); } };
    window.addEventListener("terroir:workspace-navigation", guard);
    return () => window.removeEventListener("terroir:workspace-navigation", guard);
  }, [form, currentFormRetained]);
  const reviewBinding = form ? countReviewKey(form) + JSON.stringify(form.session) : null;
  const lines = form ? countLines(form, reviewsReady === reviewBinding ? reviews : {}) : [];
  const progress = countProgress(lines);
  const visibleLines = filterCountLines(lines, query, place, view);
  const visibleKeys = new Set(visibleLines.map(line => line.key));
  const walkGroups = groupWalkByPlace(visibleLines), walkPlaces = new Map(summarizeCountWalk(lines).placeBreakdown.map(row => [row.location, row]));
  useEffect(() => {
    const epoch=generation.current;
    if (!form || !identityCurrent(epoch)) return;
    try {
      const fresh = readCountReviewSnapshot(operationStorage(), form);
      startTransition(() => { setReviews(fresh); setReviewsReady(countReviewKey(form) + JSON.stringify(form.session)); });
    } catch {
      startTransition(() => { setReviewsReady(null); setStorageBlocked(true); setNotice({ message: "Reviewed observations could not be recovered. No count can submit.", tone: "risk" }); });
    }
  }, [form,identityCurrent,setReviews]);
  useEffect(() => {
    if (!form) return;
    const epoch=generation.current;
    if(!identityCurrent(epoch))return;
    const observationKey = countFormKey(form.actorUserId, form.session.scope);
    const changed = (event: StorageEvent) => {
      if(!identityCurrent(epoch))return;
      if (event.key !== null && event.key !== countReviewKey(form) && event.key !== observationKey && event.key !== `${observationKey}:retired`) return;
      try {
        const fresh = readCountForm(operationStorage(), data.actorUserId, scope);
        if (!fresh || JSON.stringify(fresh) !== JSON.stringify(form)) {
          setStorageBlocked(true); setReviewsReady(null);
          setNotice({ message: "This count changed in another tab. Reload to review its retained observations before submitting.", tone: "risk" });
          return;
        }
        setRetired(isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId));
        setReviews(readCountReviewSnapshot(operationStorage(), form));
      } catch { setStorageBlocked(true); setReviewsReady(null); setNotice({ message: "Count recovery changed or is unavailable. No count can submit.", tone: "risk" }); }
    };
    window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed);
  }, [form, data.actorUserId, scope,identityCurrent,setReviews]);
  function review(key: string, checked: boolean) {
    if (!form || reviewLocked || recorded || reviewsReady !== reviewBinding || !archiveCurrent()) return;
    try {
      if (!currentFormRetained() || isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId)) throw new Error("stale_or_retired_form");
      setReviews(retainCountReviewSnapshot(operationStorage(), form, key, checked));
      setNotice({ message: "Observation review retained. Stock has not changed.", tone: "retained" });
    } catch { setStorageBlocked(true); setNotice({ message: "Review could not be retained against this cutoff. Reload before submitting.", tone: "risk" }); }
  }
  function update(kind: "openTargets" | "sealedTargets", id: string, value: string) {
    if (!form || locked || recorded || !archiveCurrent()) return;
    if (!currentFormEditableRetained()) { setStorageBlocked(true); setNotice({ message: "This count changed or was retired in another tab. Reload before editing or submitting.", tone: "risk" }); return; }
    editEpoch.current += 1;
    const next = { ...form, [kind]: { ...form[kind], [id]: value } };
    const saved = saveCountFormAgainst(operationStorage(), next, retainedRaw.current);
    const line = countLines(next, {}).find(line => line.kind === (kind === "openTargets" ? "bottle" : "lot") && (line.kind === "bottle" ? line.id === id : `${line.id}:${line.locationId}` === id));
    reviewToInvalidate.current = line?.key ?? null;
    if (saved) retainedRaw.current = JSON.stringify(next);
    let reviewSaved = saved;
    if (saved) {
      try {
        if (!line) throw new Error("missing_line");
        setReviews(retainCountReviewSnapshot(operationStorage(), next, line.key, false));
        reviewToInvalidate.current = null;
      } catch { reviewSaved = false; }
    }
    setForm(next,saved?JSON.stringify(next):null); setStorageBlocked(!reviewSaved);
    if (line) setRecent(previous => ({ sessionId: form.session.sessionId, entries: recordRecentCountEntry(previous.sessionId === form.session.sessionId ? previous.entries : [], { key: line.key, wine: line.wine, place: line.location, value, unit: line.kind === "bottle" ? "ml" : "pkg" }) }));
    setNotice({ message: reviewSaved ? "Observed counts retained on this browser. Stock has not changed." : "Counts or their review could not be retained. No request can submit.", tone: reviewSaved ? "retained" : "risk" });
  }
  function retryRetaining() {
    if (!form || archiveBlocked || !archiveCurrent()) return;
    try {
      const storage = operationStorage();
      const current = readCountRecoverySnapshot(storage, data.actorUserId, scope);
      if (current.retired) { setRetired(true); setStorageBlocked(false); setNotice({ message: "This cutoff is retired. Its retained observations are read-only. Remove the retired form explicitly to choose a new cutoff.", tone: "risk" }); return; }
      const wanted = JSON.stringify(form);
      // A previous write may have succeeded while its readback failed. Identical bytes need no rewrite.
      if (current.raw !== wanted && !saveCountFormAgainst(storage, form, retainedRaw.current)) throw new Error("stale_form");
      retainedRaw.current = wanted;setForm(form,wanted);
      let refreshed=readCountReviewSnapshot(storage,form);
      if(reviewToInvalidate.current)refreshed=retainCountReviewSnapshot(storage,form,reviewToInvalidate.current,false);
      reviewToInvalidate.current = null;
      setReviews(refreshed); setReviewsReady(reviewBinding); setStorageBlocked(false);
      setNotice({ message: "Count form and observation reviews retained. You can continue.", tone: "retained" });
    } catch { setStorageBlocked(true); setNotice({ message: "Recovery storage is still unavailable or changed in another tab. Your unsaved edits remain in this tab; keep it open.", tone: "risk" }); }
  }
  function retryReading() {
    if(archiveBlocked||!archiveCurrent())return;
    if (form && !currentFormRetained()) { setNotice({ message: "Your unsaved observations remain in this tab. Retain them before replacing the view with recovered storage.", tone: "risk" }); return; }
    try {
      const saved = readCountRecoverySnapshot(operationStorage(), data.actorUserId, scope);
      restoreConfirmed.current = false;
      retainedRaw.current = saved.raw;
      setForm(saved.form,saved.raw); setRetired(saved.retired); setStorageBlocked(false);
      setNotice({ message: saved.retired ? "This cutoff is retired. Its retained observations are read-only. Remove the retired form explicitly to choose a new cutoff." : "Retained count storage can be read again. Recovery did not write or remove any observations.", tone: saved.retired ? "risk" : "retained" });
    } catch (error) { setStorageBlocked(true); setNotice({ message: recoveryMessage(error), tone: "risk" }); }
  }
  function requestGuard(request: PhysicalRequest, expectedPlanRaw = planRaw.current) {
    const epoch=generation.current;
    if(!identityCurrent(epoch)||!archiveCurrent(epoch))return()=>false;
    const storage = operationStorage();
    const expectedEditEpoch = editEpoch.current;
    let expectedRetiredRaw: string | null; let expectedReviews: string | null;
    try {
      expectedRetiredRaw = storage?.getItem(`${countFormKey(data.actorUserId, scope)}:retired`) ?? null;
      expectedReviews = form ? storage?.getItem(countReviewKey(form)) ?? null : null;
    } catch { return () => false; }
    return (outgoing:PhysicalRequest=request) => {
      const request=outgoing;
      try {
        if(!identityCurrent(epoch)||!archiveCurrent(epoch))return false;
        if (editEpoch.current !== expectedEditEpoch || !storage || storage.getItem(`${countFormKey(data.actorUserId, scope)}:retired`) !== expectedRetiredRaw) return false;
        const saved = readCountRecoverySnapshot(storage, data.actorUserId, scope);
        if (request.action === "begin_count") {
          if (saved.form || saved.retired) return false;
          if (request.command.version === 1) return true;
          const plan = readCountPlan(storage, data.actorUserId, scope);
          const slice = plan.plan?.slices[plan.plan.currentIndex];
          return plan.raw === expectedPlanRaw && !!slice && slice.reviewed && slice.status === "planned"
            && slice.beginOperationKey === request.operationKey && JSON.stringify(slice.selector) === JSON.stringify(request.command);
        }
        if (request.action !== "count" || !form || !countRequestMatchesForm(form,request) || saved.retired || !currentFormRetained()
          || saved.form?.session.sessionId !== request.command.sessionId
          || storage.getItem(countReviewKey(form)) !== expectedReviews
          || !countProgress(countLines(form, readCountReviews(storage, form))).complete) return false;
        if (form.session.version === 2) {
          const plan = readCountPlan(storage, data.actorUserId, scope);
          return plan.raw === expectedPlanRaw && !!plan.plan && matchingCountSlice(plan.plan, form.session).countOperationKey === request.operationKey;
        }
        return true;
      } catch { return false; }
    };
  }
  async function begin(selector: ExactCountSelector, operationKey: string, expectedPlanRaw: string) {
    if (locked || !archiveCurrent()) return;
    try {
      const retained = readCountRecoverySnapshot(operationStorage(), data.actorUserId, scope);
      if (retained.form) { retainedRaw.current = retained.raw; setForm(retained.form,retained.raw); setRetired(retained.retired);
        setNotice({ message: "Existing count cutoff recovered without changing its observations.", tone: "retained" }); return; }
      planRaw.current = expectedPlanRaw;
      const request: PhysicalRequest = { version: 1, actorUserId: data.actorUserId, scope, operationKey, action: "begin_count", command: selector };
      restoreConfirmed.current = true;
      await operation.submit(request, requestGuard(request, expectedPlanRaw));
    } catch { setStorageBlocked(true); setNotice({ message: "Retained count recovery changed. No cutoff can replace it.", tone: "risk" }); }
  }
  async function submit() {
    if (!form || locked || recorded || reviewsReady !== reviewBinding || !archiveCurrent()) return;
    try {
      if (!currentFormRetained() || isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId)) throw new Error("stale_or_retired_form");
      if (!countProgress(countLines(form, readCountReviews(operationStorage(), form))).complete) {
        setNotice({ message: "Review every valid observation against this retained cutoff before recording. Hidden rows are included.", tone: "risk" });
        return;
      }
    } catch { setStorageBlocked(true); setReviewsReady(null); setNotice({ message: "Count storage changed or could not be read. Keep this tab open; no count can submit.", tone: "risk" }); return; }
    try {
      const currentPlan = form.session.version === 2 ? readCountPlan(operationStorage(), data.actorUserId, scope) : null;
      const operationKey = currentPlan?.plan ? matchingCountSlice(currentPlan.plan, form.session).countOperationKey : crypto.randomUUID();
      if (form.session.version === 2 && (!currentPlan?.plan || currentPlan.raw !== planRaw.current)) throw new Error("count_plan_changed");
      const request=countRequestFromForm(form,operationKey);
      await operation.submit(request, requestGuard(request));
    } catch { setNotice({ message: "Check all observations. Open-bottle ml cannot exceed capacity; sealed-package counts must be whole numbers from 0 to 1000.", tone: "risk" }); }
  }
  const frozenPrestate=useMemo(()=>{
    try{return formToken&&reviewToken&&archiveGate.binding===archiveBinding&&archiveGate.snapshot&&operation.snapshot?captureFrozenCountPrestate({active:formToken,review:reviewToken,archive:archiveGate.snapshot,journal:operation.snapshot,context:{identity:identityKey,generation:mountedGeneration}}):null;}catch{return null;}
  },[formToken,reviewToken,archiveGate,archiveBinding,operation.snapshot,identityKey,mountedGeneration]);
  function recoverFrozenAttempt(){
    const epoch=generation.current;
    if(!identityCurrent(epoch)||!frozenPrestate||!form||!countAttempt||operation.busy||!attemptMismatch||archiveBlocked)return;
    try{
      const recovered=recoverFrozenCount(operationStorage(),frozenPrestate,{identity:identityKey,generation:epoch},()=>identityCurrent(epoch));
      if(!identityCurrent(epoch))return;
      retainedRaw.current=recovered.active.raw;editEpoch.current++;setArchiveGate({binding:archiveBinding,state:"present",snapshot:recovered.archive});setForm(recovered.active.form,recovered.active.raw);setReviews(recovered.review);setReviewsReady(countReviewKey(recovered.active.form)+JSON.stringify(recovered.active.form.session));setStorageBlocked(false);
      setNotice({message:"Original frozen attempt restored for review. The different observations remain preserved separately. Review every restored value before retrying; recovery sent no request.",tone:"retained"});
    }catch{if(identityCurrent(epoch)){setStorageBlocked(true);setArchiveGate({binding:archiveBinding,state:"error"});setNotice({message:"Frozen-attempt recovery could not verify every retained step. Original observations and attempt remain preserved; reviews may already be cleared. No request was sent.",tone:"risk"});}}
  }
  function newSession() {
    if (operation.pending || operation.busy || !form || archiveBlocked || !archiveCurrent()) return;
    if (!currentFormRetained()) { setStorageBlocked(true); setNotice({ message: "This count changed in another tab. Reload before clearing a cutoff.", tone: "risk" }); return; }
    if (!retireCountSession(operationStorage(), data.actorUserId, scope, form.session.sessionId)) {
      setStorageBlocked(true); setNotice({ message: "The cutoff could not be retired. Observations remain retained.", tone: "risk" }); return;
    }
    setRetired(true);
    try { resolveCountPlanSession(operationStorage(), data.actorUserId, scope, form.session, recorded); }
    catch { setStorageBlocked(true); setNotice({ message: "Slice progress could not be retained. Its original session and observations remain open.", tone: "risk" }); return; }
    if (!clearCountForm(operationStorage(), data.actorUserId, scope)) { setStorageBlocked(true); setNotice({ message: "The old form remains retained; storage could not confirm removal.", tone: "risk" }); return; }
    retainedRaw.current = null; reviewToInvalidate.current = null; setRecent({ sessionId: "", entries: [] });
    setForm(null,null); setRetired(false); setStorageBlocked(false); setNotice({ message: "Old observation form cleared. Start a new server cutoff before counting.", tone: "retained" });
  }
  const tails = form ? countTails([...form.session.bottles.map(bottle => { const row = form.session.display?.bottles.find(item => item.bottleId === bottle.bottleId);
    return { key: `bottle:${bottle.bottleId}`, name: `bottle ${row?.wineName ?? "Physical bottle"} at ${row?.locationLabel ?? "Retained snapshot location"}`, parts: [bottle.bottleId] }; }),
    ...form.session.lots.map(lot => { const row = form.session.display?.lots.find(item => item.lotId === lot.lotId && item.custodyLocationId === lot.custodyLocationId);
      return { key: `lot:${lot.lotId}:${lot.custodyLocationId}`, name: `lot ${row?.wineName ?? "Sealed lot"} at ${row?.locationLabel ?? "Retained snapshot location"}`, parts: [lot.lotId, lot.custodyLocationId] }; })]) : new Map<string, string>();
  const recentEntries = form && recent.sessionId === form.session.sessionId
    ? recent.entries.flatMap(entry => { const line = lines.find(item => item.key === entry.key); return line ? [{ ...entry, value: line.value, tail: tails.get(entry.key) }] : []; }) : [];
  function bottleSection(form: CountForm, line: CountLine) { const bottle = form.session.bottles.find(item => item.bottleId === line.id)!; const row = form.session.display?.bottles.find((item) => item.bottleId === bottle.bottleId); return <section key={bottle.bottleId} className="rounded-card border border-edge p-md"><p className="text-control">{row?.locationLabel ?? "Retained snapshot location"} · {row?.wineName ?? "Physical bottle"}</p><details className="mt-xs text-control text-grey"><summary>Physical ID <span className={styles.mono}>…{bottle.bottleId.slice(-8)}</span> · version {bottle.stateVersion}</summary><p className={`${styles.mono} break-all`}>{bottle.bottleId}</p></details><CountObservationFields line={line} wine={row?.wineName ?? "Physical bottle"} place={row?.locationLabel ?? "Retained snapshot location"} tail={tails.get(line.key)!} value={form.openTargets[bottle.bottleId] ?? ""}
inputDisabled={locked || recorded} reviewDisabled={reviewLocked || recorded || !line.valid || reviewsReady !== reviewBinding} onValue={value => update("openTargets", bottle.bottleId, value)} onReview={checked => review(line.key, checked)}><p className="mt-xs text-control">Expected {bottle.remainingMl} ml · difference {difference(form.openTargets[bottle.bottleId], bottle.remainingMl)} ml</p></CountObservationFields></section>; }
  function lotSection(form: CountForm, line: CountLine) { const lot = form.session.lots.find(item => item.lotId === line.id && item.custodyLocationId === line.locationId)!; const row = form.session.display?.lots.find((item) => item.lotId === lot.lotId && item.custodyLocationId === lot.custodyLocationId); return <section key={`${lot.lotId}:${lot.custodyLocationId}`} className="rounded-card border border-edge p-md"><p className="text-control">{row?.locationLabel ?? "Retained snapshot location"} · {row?.wineName ?? "Sealed lot"}</p><details className="mt-xs text-control text-grey"><summary>Lot <span className={styles.mono}>…{lot.lotId.slice(-8)}</span> · location <span className={styles.mono}>…{lot.custodyLocationId.slice(-8)}</span> · posting version {lot.postingVersion}</summary><p className={`${styles.mono} break-all`}>Lot {lot.lotId}</p><p className={`${styles.mono} break-all`}>Location {lot.custodyLocationId}</p></details><CountObservationFields line={line} wine={row?.wineName ?? "Sealed lot"} place={row?.locationLabel ?? "Retained snapshot location"} tail={tails.get(line.key)!} value={form.sealedTargets[countLotTargetKey(lot)] ?? ""}
inputDisabled={locked || recorded} reviewDisabled={reviewLocked || recorded || !line.valid || reviewsReady !== reviewBinding} onValue={value => update("sealedTargets", countLotTargetKey(lot), value)} onReview={checked => review(line.key, checked)}><p className="mt-xs text-control">Expected {lot.packageCount} {lot.packageCount === 1 ? "package" : "packages"} · difference {difference(form.sealedTargets[countLotTargetKey(lot)], lot.packageCount)} {Math.abs(Number(difference(form.sealedTargets[countLotTargetKey(lot)], lot.packageCount))) === 1 ? "package" : "packages"}</p></CountObservationFields></section>; }
  return <div className="space-y-lg"><header><p className="text-control text-grey">{data.context.businessName}</p><h2 className="font-serif text-heading-sm">{data.context.venueName}</h2><Link href={`/pilot/service${scopeQuery({ businessId: scope.tenantId, venueId: scope.venueId })}`} className="mt-sm inline-flex min-h-11 items-center text-control underline focus-ring" onClick={(event) => { if (!requestWorkspaceNavigation(`/pilot/service${scopeQuery({ businessId: scope.tenantId, venueId: scope.venueId })}`)) event.preventDefault(); if (form && !currentFormRetained()) { event.preventDefault(); setNotice({ message: "Keep this tab open until its unsaved count observations can be retained.", tone: "risk" }); } }}>Return to service</Link></header>
    <OperationRecovery journal={operation.journal} busy={operation.busy} blocked={operation.blocked||archiveBlocked||attemptMismatch||!!countAttempt&&operation.pending&&!progress.complete} notice={operation.notice} retry={() => { if (archiveBlocked||!archiveCurrent())return; if (operation.journal) void operation.submit(operation.journal.request, requestGuard(operation.journal.request)); }} abandon={() => {
      if(archiveBlocked||!archiveCurrent())return;
      const saved = operation.journal;
      try {
        if (saved?.request.action === "begin_count" && saved.request.command.version === 2) resolveRejectedCountSlice(operationStorage(), data.actorUserId, scope, saved.request.operationKey, saved.request.command, saved.status);
        operation.abandonRejected();
      } catch { setStorageBlocked(true); setNotice({ message: "Rejected slice progress could not be retained. Its original attempt remains unchanged.", tone: "risk" }); }
    }} />
    {archiveBlocked&&<section aria-label="Preserved count observations unavailable" className="space-y-sm rounded-card border border-risk-ink p-md"><p role="alert" className="text-control text-risk-ink">Preserved observations could not be verified. Review, retry, clearing and new cutoffs are blocked. The retained bytes remain unchanged.</p><PressButton onClick={retryReadingArchive}>Retry reading preserved observations</PressButton></section>}
    {attemptMismatch&&countAttempt&&<section aria-label="Frozen count attempt differs" className="space-y-sm rounded-card border border-risk-ink p-md"><p role="status" className="text-control text-risk-ink">The frozen count attempt differs from these retained observations. No retry or recorded label can use this form. Both versions remain saved.</p><details className="text-control"><summary className="min-h-11 focus-ring">Review original frozen count values</summary>{countAttempt.command.entries.map(entry=><p key={entry.bottleId} className="break-all">Bottle {entry.bottleId}: {entry.targetRemainingMl} ml · expected {entry.expectedRemainingMl} ml · version {entry.expectedVersion}</p>)}{countAttempt.command.sealedEntries.map(entry=><p key={`${entry.lotId}:${entry.custodyLocationId}`} className="break-all">Lot {entry.lotId} · location {entry.custodyLocationId}: {entry.targetPackages} packages · expected {entry.expectedPackages} · posting version {entry.expectedPostingVersion}</p>)}</details><PressButton disabled={operation.busy||operation.blocked||storageBlocked||retired||archiveBlocked} onClick={recoverFrozenAttempt}>Preserve this form and review frozen attempt</PressButton></section>}
    {conflictingForm&&<details aria-label="Preserved different count observations" className="rounded-card border border-edge p-md text-control"><summary className="min-h-11 focus-ring">Different observations preserved on this browser</summary>{countLines(conflictingForm,{}).map(line=><p key={line.key} className="break-all">{line.kind==="bottle"?"Bottle":"Lot"} {line.id}{line.locationId?` · location ${line.locationId}`:""}: {line.value} {line.kind==="bottle"?"ml":"packages"}</p>)}</details>}
    {!form ? <CountSlicePlanner data={data} disabled={locked} begin={(selector, key, raw) => void begin(selector, key, raw)} /> : <section><div className="rounded-card border border-edge bg-surface p-md"><h3 className="font-serif text-subheading">Count snapshot</h3>{retired && <p role="status" className="mt-sm text-control text-risk-ink">Retired cutoff · read-only observations. Recording is disabled.</p>}{unsupportedForm && <p role="status" className="mt-sm text-control text-risk-ink">This cutoff has an expected sealed count above 1000. Recording is disabled. Clear this observation form explicitly to choose a supported cutoff.</p>}<details className="mt-xs text-control"><summary>Session <span className={styles.mono}>…{form.session.sessionId.slice(-8)}</span></summary><p className={`${styles.mono} break-all`}>{form.session.sessionId}</p></details><p className="mt-xs text-control">Cutoff: {form.session.cutoff} (UTC offset shown)</p><p className="mt-xs text-control text-grey">Difference = observed − expected. Open bottles use ml; sealed lots use whole packages. Live reads never replace this snapshot.</p>{recorded ? <p role="status" className="mt-sm text-control">Count recorded with a matching receipt. Start a new cutoff for another count.</p> : null}</div>
    <div className="mt-md grid gap-md rounded-card border border-edge p-md" aria-label="Count progress">
      <p role="status" aria-atomic="true" className="text-control">{progress.reviewed} of {progress.total} reviewed · {progress.remaining} remaining · {progress.discrepancies} discrepancies · {progress.invalid} invalid</p>
      <progress className="w-full" aria-label="Reviewed count observations" value={progress.reviewed} max={progress.total || 1}/>
      <p className="text-control text-ink-soft">Expected values are starting suggestions. Check the physical stock and explicitly mark each observation reviewed. Editing a value clears that mark.</p>
      <label className="grid gap-xs text-control">Find count wine, place or exact ID<input className={INPUT} type="search" value={query} onChange={event => setQuery(event.target.value)}/></label>
      <div className="grid gap-md sm:grid-cols-2"><label className="grid gap-xs text-control">Count place<select className={INPUT} value={place} onChange={event => setPlace(event.target.value)}><option value="">All places</option>{[...new Set(lines.map(line => line.location))].sort().map(location => <option key={location} value={location}>{location}</option>)}</select></label>
      <label className="grid gap-xs text-control">Show observations<select className={INPUT} value={view} onChange={event => setView(event.target.value as CountView)}><option value="all">All observations</option><option value="remaining">Still to review</option><option value="discrepancies">Discrepancies</option></select></label></div>
      <CountWalkControls key={form.session.sessionId} lines={lines} visibleKeys={visibleKeys} query={query} place={place} view={view} disabled={locked || recorded} onView={setView} onClearFilters={() => { setQuery(""); setPlace(""); setView("all"); }} />
      <p className="text-control text-ink-soft">Showing {visibleLines.length} of {progress.total}. Filters only change this view. Recording always includes the whole saved cutoff.</p>
      {visibleLines.length === 0 && <p className="text-control">No observations match this view. Change the filters to continue.</p>}
    </div><CountRecentStrip key={form.session.sessionId} entries={recentEntries} visibleKeys={visibleKeys} disabled={locked || recorded} />
    <form className="mt-md space-y-md" onSubmit={(event) => { event.preventDefault(); const submitter = (event.nativeEvent as SubmitEvent).submitter; if (submitter instanceof HTMLButtonElement && submitter.form === event.currentTarget && submitter.name === "countAction" && submitter.value === "record") void submit(); }}>{walkGroups.map(group => <CountPlaceGroup key={group.location} location={group.location} progress={walkPlaces.get(group.location)}>{group.lines.map(line => line.kind === "bottle" ? bottleSection(form, line) : lotSection(form, line))}</CountPlaceGroup>)}<CountEndSummary lines={lines} tails={tails} status={retired ? "retired" : recorded ? "recorded" : countAttempt && (operation.journal?.status === "stale" || operation.journal?.status === "conflict") ? "rejected" : operation.busy || (countAttempt && (operation.journal?.status === "prepared" || operation.journal?.status === "uncertain")) ? "pending" : locked ? "blocked" : "editing"} /><ActionIsland label="Review count correction" title="Review the whole count" dirty={operation.pending} blockedMessage="Check the retained receipt or resolve a rejected count. Uncertain attempts cannot be cleared."><p className="text-control">All observations belong to this saved snapshot. If any stock changed after this snapshot, the whole count is rejected and nothing is recorded.</p><PressButton type="submit" name="countAction" value="record" className="mt-md" tone="primary" busy={operation.busy} disabled={locked || recorded || !progress.complete || reviewsReady !== reviewBinding}>Retain and record whole count</PressButton></ActionIsland></form><PressButton className="mt-md" disabled={operation.pending || operation.busy || archiveBlocked} onClick={newSession}>{retired ? "Remove retired observation form" : recorded ? "Start another count" : "Clear observation form and choose a new cutoff"}</PressButton></section>}
    <PosPanel key={`${data.actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={data.actorUserId} scope={scope} />
    <p role="status" className={`text-control ${notice.tone === "risk" ? "text-risk-ink" : "text-ink-soft"}`}>{notice.message}</p>{storageBlocked && form && !retired ? <PressButton onClick={retryRetaining}>Retry retaining count form</PressButton> : null}{storageBlocked && (!form || retired) ? <PressButton onClick={retryReading}>Retry reading retained count</PressButton> : null}</div>;
}

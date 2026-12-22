"use client";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import { useWorkspaceAccess } from "../service/workspace-access";

import Link from "next/link";
import { CountSlicePlanner } from "./count-slice-planner";
import { bindCountPlanSession, matchingCountSlice, readCountPlan, resolveCountPlanSession, resolveRejectedCountSlice } from "@/domains/custody/count-plan-recovery";
import type { ExactCountSelector } from "@/domains/custody/count-selector";
import {canonicalPhysicalRequest,type PhysicalRequest } from "@/domains/custody/physical-request";
import {countRequestFromForm,countRequestMatchesForm,readCountConflictSnapshot,countConflictSnapshotCurrent,type CountConflictSnapshot} from "@/domains/custody/count-attempt";
import {captureFrozenCountPrestate,recoverFrozenCount} from "./count-frozen-recovery";
import {useCountObservations} from "./use-count-observations";
import { PosPanel } from "./pos-panel";
import { COUNT_HEADING_ID, CountProgressPanel, CountSessionCard, CountSteps } from "./count-session-view";
import { AccessNote, useVenueAbility } from "../service/venue-access";
import { CountBottleLine, CountLotLine, countFormTails } from "./count-lines";
import { ArchiveBlockedPanel, ConflictingObservations, FrozenAttemptPanel } from "./count-recovery-panels";
import { CountRecentStrip } from "./count-fast-entry-controls";
import { recordRecentCountEntry, type RecentCountEntry } from "./count-fast-entry";
import { CountEndSummary, CountPlaceGroup, CountWalkControls } from "./count-walk-summary"; import { groupWalkByPlace, summarizeCountWalk } from "./count-walk";
import { countLines, countProgress, filterCountLines, readCountReviews, readCountReviewSnapshot, retainCountReviewSnapshot, countReviewKey, type CountLine, type CountView } from "./count-progress";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { plural } from "../service/service-words";
import { startTransition, useCallback, useEffect, useRef, useState, useMemo, useLayoutEffect } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { countSessionSchema } from "@/domains/custody/count-session";
import { clearCountForm, freshCountForm, readCountForm, readCountFormSnapshot, readCountRecoverySnapshot, saveCountFormAgainst, countFormKey, countLotTargetKey, isCountSessionRetired, retireCountSession, type CountForm } from "@/domains/custody/count-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { StockWorkspaceLoader } from "../service/stock-workspace";
import { OperationRecovery } from "../service/operation-recovery";
import { scopeQuery, type VenueSelection } from "../service/physical-client-api";
import { operationStorage, usePhysicalOperation } from "../service/use-physical-operation";

function recoveryMessage(error: unknown): string {
  return error instanceof Error && error.message === "ambiguous_legacy_count_locations"
    ? "This older count saved one number for a wine kept in more than one place, so it can’t be recorded, and a new count can’t start on this device while it’s here. Nothing was changed. Count on another device for now."
    : "The count saved on this device couldn’t be read, so it can’t be recorded. Nothing was changed. Reload the page.";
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
  const ability = useVenueAbility(tenantId, venueId, "count");
  const canAct = ability.state === "allowed";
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
  const locked = !canAct || readState !== "current" || operation.busy || operation.pending || operation.blocked || storageBlocked || retired || unsupportedForm || attemptMismatch || archiveBlocked;
  const reviewLocked=!canAct||readState!=="current"||operation.busy||operation.blocked||storageBlocked||retired||unsupportedForm||attemptMismatch||archiveBlocked;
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
        if (saved.retired) setNotice({ message: "This count was closed. Its numbers are kept for reading only. Clear it to start a new count.", tone: "risk" });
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
          startTransition(() => { if (!form) setForm(existing.form,existing.raw); setRetired(true); setNotice({ message: "This count was closed. Its numbers are kept for reading only. Clear it to start a new count.", tone: "risk" }); });
          return;
        }
        if (existing.form.session.sessionId !== session.data.sessionId) {
          startTransition(() => { setStorageBlocked(true); setNotice({ message: "Another count is saved on this device. Reload the page to open it; nothing was replaced.", tone: "risk" }); });
        } else if (!form) {
          retainedRaw.current = existing.raw;
          startTransition(() => setForm(existing.form,existing.raw));
        }
        return;
      }
      if (form) {
        startTransition(() => { setStorageBlocked(true); setNotice({ message: "This count changed in another tab. Your numbers here are kept and nothing was replaced.", tone: "risk" }); });
        return;
      }
      if (isCountSessionRetired(storage, data.actorUserId, scope, session.data.sessionId)) return;
      if (session.data.lots.some(lot => lot.packageCount > 1000)) {
        startTransition(() => setNotice({ message: "A place in this count holds more than 1,000 sealed bottles of one wine, which this screen can’t count. Nothing was recorded. Plan a smaller count.", tone: "risk" }));
        return;
      }
      if (!restoreConfirmed.current) return;
      if (session.data.version === 2) planRaw.current = bindCountPlanSession(storage, data.actorUserId, scope, session.data) ?? null;
      const next = freshCountForm(data.actorUserId, session.data);
      const saved = saveCountFormAgainst(storage, next, null);
      retainedRaw.current = saved ? JSON.stringify(next) : null;
      startTransition(() => {
        setForm(next,saved?JSON.stringify(next):null);
        if (!saved) { setStorageBlocked(true); setNotice({ message: "This device couldn’t save the new count, so it can’t be recorded yet. Keep this tab open and try saving again.", tone: "risk" }); }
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
    try{const token=readCountConflictSnapshot(operationStorage(),form,countAttempt);if(!identityCurrent(epoch))return;setArchiveGate({binding:archiveBinding,state:token.raw===null?"absent":"present",snapshot:token});setNotice({message:"Both saved counts were checked. Nothing was changed.",tone:"retained"});}
    catch{if(identityCurrent(epoch)){setArchiveGate({binding:archiveBinding,state:"error"});setNotice({message:"The saved counts still can’t be checked. Nothing was changed.",tone:"risk"});}}
  }
  useEffect(() => {
    if (!form || recorded) return;
    const guard = (event: BeforeUnloadEvent) => { if (!currentFormRetained()) event.preventDefault(); };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [form, recorded, currentFormRetained]);
  useEffect(() => {
    const guard = (event: Event) => { if (form && !currentFormRetained()) { event.preventDefault(); setNotice({ message: "Keep this tab open: some numbers aren’t saved on this device yet.", tone: "risk" }); } };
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
      startTransition(() => { setReviewsReady(null); setStorageBlocked(true); setNotice({ message: "Your ticks couldn’t be read back, so the count can’t be recorded. Reload the page.", tone: "risk" }); });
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
          setNotice({ message: "This count changed in another tab. Reload the page and check it before recording.", tone: "risk" });
          return;
        }
        setRetired(isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId));
        setReviews(readCountReviewSnapshot(operationStorage(), form));
      } catch { setStorageBlocked(true); setReviewsReady(null); setNotice({ message: "The saved count changed or can’t be read, so it can’t be recorded. Reload the page.", tone: "risk" }); }
    };
    window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed);
  }, [form, data.actorUserId, scope,identityCurrent,setReviews]);
  function review(key: string, checked: boolean) {
    if (!form || reviewLocked || recorded || reviewsReady !== reviewBinding || !archiveCurrent()) return;
    try {
      if (!currentFormRetained() || isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId)) throw new Error("stale_or_retired_form");
      setReviews(retainCountReviewSnapshot(operationStorage(), form, key, checked));
      setNotice({ message: "Tick saved. Stock hasn’t changed.", tone: "retained" });
    } catch { setStorageBlocked(true); setNotice({ message: "The tick couldn’t be saved. Reload the page before recording.", tone: "risk" }); }
  }
  function update(kind: "openTargets" | "sealedTargets", id: string, value: string) {
    if (!form || locked || recorded || !archiveCurrent()) return;
    if (!currentFormEditableRetained()) { setStorageBlocked(true); setNotice({ message: "This count changed or was closed in another tab. Reload the page before changing it.", tone: "risk" }); return; }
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
    setNotice({ message: reviewSaved ? "Saved on this device. Stock doesn’t change until you record the count." : "This device couldn’t save that number, so the count can’t be recorded yet. Try saving again.", tone: reviewSaved ? "retained" : "risk" });
  }
  function retryRetaining() {
    if (!form || archiveBlocked || !archiveCurrent()) return;
    try {
      const storage = operationStorage();
      const current = readCountRecoverySnapshot(storage, data.actorUserId, scope);
      if (current.retired) { setRetired(true); setStorageBlocked(false); setNotice({ message: "This count was closed. Its numbers are kept for reading only. Clear it to start a new count.", tone: "risk" }); return; }
      const wanted = JSON.stringify(form);
      // A previous write may have succeeded while its readback failed. Identical bytes need no rewrite.
      if (current.raw !== wanted && !saveCountFormAgainst(storage, form, retainedRaw.current)) throw new Error("stale_form");
      retainedRaw.current = wanted;setForm(form,wanted);
      let refreshed=readCountReviewSnapshot(storage,form);
      if(reviewToInvalidate.current)refreshed=retainCountReviewSnapshot(storage,form,reviewToInvalidate.current,false);
      reviewToInvalidate.current = null;
      setReviews(refreshed); setReviewsReady(reviewBinding); setStorageBlocked(false);
      setNotice({ message: "Saved. You can keep counting.", tone: "retained" });
    } catch { setStorageBlocked(true); setNotice({ message: "This device still can’t save, or the count changed in another tab. Your numbers are still in this tab; keep it open.", tone: "risk" }); }
  }
  function retryReading() {
    if(archiveBlocked||!archiveCurrent())return;
    if (form && !currentFormRetained()) { setNotice({ message: "Some numbers in this tab aren’t saved yet. Save them before reading the saved count again.", tone: "risk" }); return; }
    try {
      const saved = readCountRecoverySnapshot(operationStorage(), data.actorUserId, scope);
      restoreConfirmed.current = false;
      retainedRaw.current = saved.raw;
      setForm(saved.form,saved.raw); setRetired(saved.retired); setStorageBlocked(false);
      setNotice({ message: saved.retired ? "This count was closed. Its numbers are kept for reading only. Clear it to start a new count." : "The saved count can be read again. Nothing was changed.", tone: saved.retired ? "risk" : "retained" });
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
        setNotice({ message: "Your saved count was reopened. Nothing was changed.", tone: "retained" }); return; }
      planRaw.current = expectedPlanRaw;
      const request: PhysicalRequest = { version: 1, actorUserId: data.actorUserId, scope, operationKey, action: "begin_count", command: selector };
      restoreConfirmed.current = true;
      await operation.submit(request, requestGuard(request, expectedPlanRaw));
    } catch { setStorageBlocked(true); setNotice({ message: "The count saved on this device changed, so a new count can’t start. Reload the page.", tone: "risk" }); }
  }
  async function submit() {
    if (!form || locked || recorded || reviewsReady !== reviewBinding || !archiveCurrent()) return;
    try {
      if (!currentFormRetained() || isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId)) throw new Error("stale_or_retired_form");
      if (!countProgress(countLines(form, readCountReviews(operationStorage(), form))).complete) {
        setNotice({ message: "Tick every line before recording, including lines hidden by the filters.", tone: "risk" });
        return;
      }
    } catch { setStorageBlocked(true); setReviewsReady(null); setNotice({ message: "The saved count changed or couldn’t be read. Keep this tab open; the count can’t be recorded yet.", tone: "risk" }); return; }
    try {
      const currentPlan = form.session.version === 2 ? readCountPlan(operationStorage(), data.actorUserId, scope) : null;
      const operationKey = currentPlan?.plan ? matchingCountSlice(currentPlan.plan, form.session).countOperationKey : crypto.randomUUID();
      if (form.session.version === 2 && (!currentPlan?.plan || currentPlan.raw !== planRaw.current)) throw new Error("count_plan_changed");
      const request=countRequestFromForm(form,operationKey);
      await operation.submit(request, requestGuard(request));
    } catch { setNotice({ message: "Check the numbers. An open bottle can’t hold more ml than its size, and sealed bottles must be whole numbers from 0 to 1,000.", tone: "risk" }); }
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
      setNotice({message:"The numbers you tried to record are back for checking. The newer numbers are kept separately. Check every number before trying again; nothing was sent.",tone:"retained"});
    }catch{if(identityCurrent(epoch)){setStorageBlocked(true);setArchiveGate({binding:archiveBinding,state:"error"});setNotice({message:"The earlier numbers couldn’t be fully restored. Both sets are still saved, but some ticks may be cleared. Nothing was sent.",tone:"risk"});}}
  }
  function newSession() {
    if (operation.pending || operation.busy || !form || archiveBlocked || !archiveCurrent()) return;
    if (!currentFormRetained()) { setStorageBlocked(true); setNotice({ message: "This count changed in another tab. Reload the page before clearing it.", tone: "risk" }); return; }
    if (!retireCountSession(operationStorage(), data.actorUserId, scope, form.session.sessionId)) {
      setStorageBlocked(true); setNotice({ message: "The count couldn’t be closed. Your numbers are still saved.", tone: "risk" }); return;
    }
    setRetired(true);
    try { resolveCountPlanSession(operationStorage(), data.actorUserId, scope, form.session, recorded); }
    catch { setStorageBlocked(true); setNotice({ message: "The count plan couldn’t be updated. This count and its numbers stay open.", tone: "risk" }); return; }
    if (!clearCountForm(operationStorage(), data.actorUserId, scope)) { setStorageBlocked(true); setNotice({ message: "The finished count couldn’t be cleared from this device. It is still saved.", tone: "risk" }); return; }
    retainedRaw.current = null; reviewToInvalidate.current = null; setRecent({ sessionId: "", entries: [] });
    setForm(null,null); setRetired(false); setStorageBlocked(false); setNotice({ message: "Count cleared. Start a new count when you’re ready.", tone: "retained" });
  }
  const tails = countFormTails(form);
  const recentEntries = form && recent.sessionId === form.session.sessionId
    ? recent.entries.flatMap(entry => { const line = lines.find(item => item.key === entry.key); return line ? [{ ...entry, value: line.value, tail: tails.get(entry.key) }] : []; }) : [];
  function lineSection(form: CountForm, line: CountLine) {
    const props = { form, line, tail: tails.get(line.key)!, sameName: lines.some(other => other.key !== line.key && other.wine === line.wine && other.location === line.location), inputDisabled: locked || recorded, reviewDisabled: reviewLocked || recorded || !line.valid || reviewsReady !== reviewBinding, onReview: (checked: boolean) => review(line.key, checked) };
    return line.kind === "bottle" ? <CountBottleLine key={line.id} {...props} onValue={value => update("openTargets", line.id, value)} />
      : <CountLotLine key={`${line.id}:${line.locationId}`} {...props} onValue={value => update("sealedTargets", countLotTargetKey({ lotId: line.id, custodyLocationId: line.locationId }), value)} />;
  }
  const serviceHref = `/pilot/service${scopeQuery({ businessId: scope.tenantId, venueId: scope.venueId })}`;
  const canOpenService = ability.state === "denied" ? Boolean(ability.capabilities?.service) : ability.state !== "allowed" || ability.capabilities?.service !== false;
  const step = !form ? 1 : recorded || progress.complete ? 3 : 2;
  const status = retired ? "retired" : recorded ? "recorded" : countAttempt && (operation.journal?.status === "stale" || operation.journal?.status === "conflict") ? "rejected" : operation.busy || (countAttempt && (operation.journal?.status === "prepared" || operation.journal?.status === "uncertain")) ? "pending" : locked ? "blocked" : "editing";
  return <div className="space-y-lg"><header><h2 className="break-words text-control text-grey">At <span className="font-medium text-ink">{data.context.venueName}</span> · {data.context.businessName}</h2>{canOpenService ? <Link href={serviceHref} className="inline-flex min-h-11 items-center text-control underline focus-ring" onClick={(event) => { if (!requestWorkspaceNavigation(serviceHref)) event.preventDefault(); if (form && !currentFormRetained()) { event.preventDefault(); setNotice({ message: "Keep this tab open: some numbers aren’t saved on this device yet.", tone: "risk" }); } }}>Back to Service</Link> : null}</header>
    {ability.state === "denied" && !form ? null : <CountSteps step={step} />}
    <AccessNote ability={ability} task="count" selection={{ businessId: tenantId, venueId }} />
    <OperationRecovery saidBelow={form ? COUNT_HEADING_ID : undefined} journal={operation.journal} busy={operation.busy} blocked={!canAct||operation.blocked||archiveBlocked||attemptMismatch||!!countAttempt&&operation.pending&&!progress.complete} notice={operation.notice} retry={() => { if (!canAct||archiveBlocked||!archiveCurrent())return; if (operation.journal) void operation.submit(operation.journal.request, requestGuard(operation.journal.request)); }} abandon={() => {
      if(!canAct||archiveBlocked||!archiveCurrent())return;
      const saved = operation.journal;
      try {
        if (saved?.request.action === "begin_count" && saved.request.command.version === 2) resolveRejectedCountSlice(operationStorage(), data.actorUserId, scope, saved.request.operationKey, saved.request.command, saved.status);
        operation.abandonRejected();
      } catch { setStorageBlocked(true); setNotice({ message: "The count plan couldn’t be updated. The earlier attempt is unchanged.", tone: "risk" }); }
    }} />
    {archiveBlocked&&<ArchiveBlockedPanel onRetry={retryReadingArchive} />}
    {attemptMismatch&&countAttempt&&<FrozenAttemptPanel attempt={countAttempt} disabled={!canAct||operation.busy||operation.blocked||storageBlocked||retired||archiveBlocked} onRecover={recoverFrozenAttempt} />}
    {conflictingForm&&<ConflictingObservations form={conflictingForm} />}
    {!form ? (canAct ? <CountSlicePlanner data={data} disabled={locked} begin={(selector, key, raw) => void begin(selector, key, raw)} /> : null) : <section aria-label="This count"><CountSessionCard form={form} retired={retired} unsupported={unsupportedForm} recorded={recorded} />
    <CountProgressPanel lines={lines} progress={progress} shown={visibleLines.length} query={query} place={place} view={view} onQuery={setQuery} onPlace={setPlace} onView={setView}>
      <CountWalkControls key={form.session.sessionId} lines={lines} visibleKeys={visibleKeys} query={query} place={place} view={view} disabled={locked || recorded} onView={setView} onClearFilters={() => { setQuery(""); setPlace(""); setView("all"); }} />
    </CountProgressPanel><CountRecentStrip key={form.session.sessionId} entries={recentEntries} visibleKeys={visibleKeys} disabled={locked || recorded} />
    <form className="mt-md space-y-md" onSubmit={event => event.preventDefault()}>{walkGroups.map(group => <CountPlaceGroup key={group.location} location={group.location} progress={walkPlaces.get(group.location)}>{group.lines.map(line => lineSection(form, line))}</CountPlaceGroup>)}<CountEndSummary lines={lines} tails={tails} status={status} /></form>
      {canAct && !retired && !recorded ? <section aria-label="Finish the count" className="mt-md rounded-card border border-rule bg-surface shadow-card p-md"><h3 className="font-serif text-subheading">Record the count</h3><p className="mt-xs text-control">Recording sets stock to what you counted, for every line in this count. If stock changed after the count started, nothing is recorded and you&rsquo;ll be told.</p>{!progress.complete ? <p className="mt-xs text-control text-ink-soft">Tick every line first: {plural(progress.remaining, "line")} still to check{progress.invalid ? `, ${plural(progress.invalid, "line")} need a number` : ""}.</p> : null}<PressButton type="button" className="mt-md" tone="primary" busy={operation.busy} disabled={locked || recorded || !progress.complete || reviewsReady !== reviewBinding} onClick={() => void submit()}>Record count</PressButton></section> : null}
    {canAct ? <PressButton className="mt-md" disabled={operation.pending || operation.busy || archiveBlocked} onClick={newSession}>{retired ? "Clear this closed count" : recorded ? "Start another count" : "Discard this count and start over"}</PressButton> : null}</section>}
    <PosPanel key={`${data.actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={data.actorUserId} scope={scope} />
    <p role="status" className={`text-control ${notice.tone === "risk" ? "text-risk-ink" : "text-ink-soft"}`}>{notice.message}</p>{storageBlocked && form && !retired ? <PressButton onClick={retryRetaining}>Try saving again</PressButton> : null}{storageBlocked && (!form || retired) ? <PressButton onClick={retryReading}>Try reading the saved count again</PressButton> : null}</div>;
}

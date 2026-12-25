"use client";
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AvailabilityReadState } from "@/domains/custody/availability";
import { countConflictSnapshotCurrent, countRequestFromForm, countRequestMatchesForm, readCountConflictSnapshot, type CountConflictSnapshot } from "@/domains/custody/count-attempt";
import { clearCountForm, countFormKey, freshCountForm, isCountSessionRetired, readCountForm, readCountFormSnapshot, readCountRecoverySnapshot, retireCountSession, saveCountFormAgainst, type CountForm } from "@/domains/custody/count-form";
import { bindCountPlanSession, matchingCountSlice, readCountPlan, resolveCountPlanSession, resolveRejectedCountSlice } from "@/domains/custody/count-plan-recovery";
import type { ExactCountSelector } from "@/domains/custody/count-selector";
import { countSessionSchema } from "@/domains/custody/count-session";
import { canonicalPhysicalRequest, type PhysicalRequest } from "@/domains/custody/physical-request";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { operationStorage, usePhysicalOperation } from "../service/use-physical-operation";
import { loadStock } from "../service/physical-client-api";
import { useVenueAbility } from "../service/venue-access";
import { useWorkspaceAccess } from "../service/workspace-access";
import { recordRecentCountEntry, type RecentCountEntry } from "./count-fast-entry";
import { captureFrozenCountPrestate, recoverFrozenCount } from "./count-frozen-recovery";
import { countGroupLines, countGroupTails, sealedTargetsFor, stockFacts, type CountGroupLine, type StockFacts } from "./count-groups";
import { countOutsideKey, outsideMoved, outsideShown, readOutsideSeen, retainOutsideSeen, type OutsideSeen } from "./count-outside";
import { countLines, countProgress, countReviewKey, filterCountLines, readCountReviews, readCountReviewSnapshot, retainCountReviewSnapshot, type CountReviews, type CountView } from "./count-progress";
import { createCountRequestGuard, recoveryMessage } from "./count-request-guard";
import { groupWalkByPlace, summarizeCountWalk } from "./count-walk";
import type { CountEndStatus } from "./count-walk-summary";
import { useCountObservations } from "./use-count-observations";

const memberKeys = (lines: readonly CountGroupLine[]) => lines.flatMap(line => line.members.map(member => member.key));

/** Everything the count screen knows and does: saved numbers, ticks, the walk, sending and recovery. No markup. */
export function useCountWorkspace(data: StockWorkspace, refresh: () => void, readState: AvailabilityReadState) {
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
  const reviewToInvalidate = useRef<{ keys: string[]; outside: OutsideSeen } | null>(null);
  const [outsideSeen, setOutsideSeen] = useState<OutsideSeen>({});
  const checkingRef = useRef(false), [checking, setChecking] = useState(false);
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
  const locked = !canAct || readState !== "current" || operation.busy || checking || operation.pending || operation.blocked || storageBlocked || retired || unsupportedForm || attemptMismatch || archiveBlocked;
  const reviewLocked=!canAct||readState!=="current"||operation.busy||checking||operation.blocked||storageBlocked||retired||unsupportedForm||attemptMismatch||archiveBlocked;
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
  const facts = useMemo(() => stockFacts(data), [data]);
  const grouped = (current: CountForm, stock: StockFacts, ticks: CountReviews, seen: OutsideSeen) =>
    countGroupLines(countLines(current, ticks), new Map(current.session.bottles.map(bottle => [bottle.bottleId, bottle.lotId])), stock, seen);
  // Once a count was sent its numbers are settled, and asking for new ticks would only stand in the way of finding out what became of it.
  const lines = form ? grouped(form, facts, reviewsReady === reviewBinding ? reviews : {}, countAttempt || retired ? {} : outsideSeen) : [];
  const progress = countProgress(lines);
  const visibleLines = filterCountLines(lines, query, place, view);
  const visibleKeys = new Set(visibleLines.map(line => line.key));
  const walkGroups = groupWalkByPlace(visibleLines), walkPlaces = new Map(summarizeCountWalk(lines).placeBreakdown.map(row => [row.location, row]));
  useEffect(() => {
    const epoch=generation.current;
    if (!form || !identityCurrent(epoch)) return;
    try {
      const fresh = readCountReviewSnapshot(operationStorage(), form), seen = readOutsideSeen(operationStorage(), form);
      startTransition(() => { setReviews(fresh); setOutsideSeen(seen); setReviewsReady(countReviewKey(form) + JSON.stringify(form.session)); });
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
      if (event.key !== null && event.key !== countReviewKey(form) && event.key !== countOutsideKey(form) && event.key !== observationKey && event.key !== `${observationKey}:retired`) return;
      try {
        const fresh = readCountForm(operationStorage(), data.actorUserId, scope);
        if (!fresh || JSON.stringify(fresh) !== JSON.stringify(form)) {
          setStorageBlocked(true); setReviewsReady(null);
          setNotice({ message: "This count changed in another tab. Reload the page and check it before recording.", tone: "risk" });
          return;
        }
        setRetired(isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId));
        setReviews(readCountReviewSnapshot(operationStorage(), form)); setOutsideSeen(readOutsideSeen(operationStorage(), form));
      } catch { setStorageBlocked(true); setReviewsReady(null); setNotice({ message: "The saved count changed or can’t be read, so it can’t be recorded. Reload the page.", tone: "risk" }); }
    };
    window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed);
  }, [form, data.actorUserId, scope,identityCurrent,setReviews]);
  /** One tick covers every saved lot behind the given lines, in one write. */
  function review(targets: readonly CountGroupLine[], checked: boolean) {
    if (!form || reviewLocked || recorded || reviewsReady !== reviewBinding || !archiveCurrent()) return;
    try {
      if (!currentFormRetained() || isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId)) throw new Error("stale_or_retired_form");
      // First what the tick rests on: a tick must never be saved without it.
      if (checked) setOutsideSeen(retainOutsideSeen(operationStorage(), form, outsideShown(targets)));
      setReviews(retainCountReviewSnapshot(operationStorage(), form, memberKeys(targets), checked));
      setNotice({ message: "Tick saved. Stock hasn’t changed.", tone: "retained" });
    } catch { setStorageBlocked(true); setNotice({ message: "The tick couldn’t be saved. Reload the page before recording.", tone: "risk" }); }
  }
  function update(line: CountGroupLine, value: string) {
    if (!form || locked || recorded || !archiveCurrent()) return;
    if (!currentFormEditableRetained()) { setStorageBlocked(true); setNotice({ message: "This count changed or was closed in another tab. Reload the page before changing it.", tone: "risk" }); return; }
    editEpoch.current += 1;
    const next = line.kind === "bottle" ? { ...form, openTargets: { ...form.openTargets, [line.id]: value } }
      : { ...form, sealedTargets: { ...form.sealedTargets, ...sealedTargetsFor(line, value) } };
    const saved = saveCountFormAgainst(operationStorage(), next, retainedRaw.current);
    // Every lot of the line loses its tick, also a lot whose own number stayed the same.
    const keys = memberKeys([line]), outside = outsideShown([line]);
    reviewToInvalidate.current = { keys, outside };
    if (saved) retainedRaw.current = JSON.stringify(next);
    let reviewSaved = saved;
    if (saved) {
      try {
        setReviews(retainCountReviewSnapshot(operationStorage(), next, keys, false));
        setOutsideSeen(retainOutsideSeen(operationStorage(), next, outside));
        reviewToInvalidate.current = null;
      } catch { reviewSaved = false; }
    }
    setForm(next,saved?JSON.stringify(next):null); setStorageBlocked(!reviewSaved);
    setRecent(previous => ({ sessionId: form.session.sessionId, entries: recordRecentCountEntry(previous.sessionId === form.session.sessionId ? previous.entries : [], { key: line.key, wine: line.wine, place: line.location, value, unit: line.kind === "bottle" ? "ml" : "pkg" }) }));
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
      let refreshed=readCountReviewSnapshot(storage,form),seen=readOutsideSeen(storage,form);
      if(reviewToInvalidate.current){refreshed=retainCountReviewSnapshot(storage,form,reviewToInvalidate.current.keys,false);seen=retainOutsideSeen(storage,form,reviewToInvalidate.current.outside);}
      reviewToInvalidate.current = null;
      setReviews(refreshed); setOutsideSeen(seen); setReviewsReady(reviewBinding); setStorageBlocked(false);
      setNotice({ message: "Saved. You can keep counting.", tone: "retained" });
    } catch { setStorageBlocked(true); setNotice({ message: "This device still can’t save, or the count changed in another tab. Your numbers are still in this tab; keep it open.", tone: "risk" }); }
  }
  /** The numbers this tab holds were never saved and the saved count moved on: give up this tab's copy, never the saved one. */
  function abandonUnsaved() {
    if (archiveBlocked || !archiveCurrent()) return;
    // As in newSession: another tab may have sent the count, and this tab's form is not its latest word.
    if (!operation.isRetainedCurrent()) { setNotice({ message: "This count was sent from another tab, so it can’t be changed here. Nothing was changed. Reload the page.", tone: "risk" }); return; }
    try {
      const saved = readCountRecoverySnapshot(operationStorage(), data.actorUserId, scope);
      retainedRaw.current = saved.raw; reviewToInvalidate.current = null; editEpoch.current += 1;
      setForm(saved.form, saved.raw); setRetired(saved.retired); setStorageBlocked(false);
      const state = saved.form === null ? "is empty" : saved.retired ? "was closed" : "is open";
      setNotice({ message: `The numbers that couldn’t be saved in this tab were dropped. The count saved on this device ${state}.`, tone: "retained" });
    } catch (error) { setStorageBlocked(true); setNotice({ message: recoveryMessage(error), tone: "risk" }); }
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
    const epoch = generation.current;
    return createCountRequestGuard({ request, expectedPlanRaw, actorUserId: data.actorUserId, scope, form, currentFormRetained,
      current: () => identityCurrent(epoch) && archiveCurrent(epoch), editEpoch: () => editEpoch.current });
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
  /**
   * The database checks the deliveries in this count, and refuses the count when other stock of the same wine at the same
   * place moved after it began. The bottles outside it, which a person may have taken off a
   * whole-shelf number, are read again here: when they changed, nothing is sent and those lines lose their tick.
   */
  async function outsideStillAsShown(current: CountForm): Promise<boolean> {
    const fresh = await loadStock({ businessId: tenantId, venueId });
    if (fresh.kind !== "loaded" || fresh.data.actorUserId !== data.actorUserId || fresh.data.scope.actorId !== actorId) {
      setNotice({ message: "Stock couldn’t be checked just before recording, so nothing was sent. Your numbers and ticks are saved. Try again.", tone: "risk" }); return false;
    }
    const moved = outsideMoved(lines, grouped(current, stockFacts(fresh.data), {}, {}));
    if (!moved.length) return true;
    try { setOutsideSeen(retainOutsideSeen(operationStorage(), current, outsideShown(moved))); }
    catch { setStorageBlocked(true); setNotice({ message: "Stock changed, and this device couldn’t save which lines to check again. Nothing was sent. Reload the page.", tone: "risk" }); return false; }
    setNotice({ message: `Nothing was recorded. Bottles outside this count changed for ${moved.length === 1 ? `${moved[0].wine} at ${moved[0].location}, so its tick is cleared` : `${moved.length} lines, so their ticks are cleared`}. This count can’t be recorded any more: press Discard this count and start over, then count again.`, tone: "risk" });
    refresh(); return false;
  }
  async function submit() {
    if (!form || locked || checkingRef.current || recorded || reviewsReady !== reviewBinding || !archiveCurrent()) return;
    try {
      if (!currentFormRetained() || isCountSessionRetired(operationStorage(), data.actorUserId, scope, form.session.sessionId)) throw new Error("stale_or_retired_form");
      if (!progress.complete || !countProgress(countLines(form, readCountReviews(operationStorage(), form))).complete) {
        setNotice({ message: "Tick every line before recording, including lines hidden by the filters.", tone: "risk" });
        return;
      }
    } catch { setStorageBlocked(true); setReviewsReady(null); setNotice({ message: "The saved count changed or couldn’t be read. Keep this tab open; the count can’t be recorded yet.", tone: "risk" }); return; }
    try {
      const currentPlan = form.session.version === 2 ? readCountPlan(operationStorage(), data.actorUserId, scope) : null;
      const operationKey = currentPlan?.plan ? matchingCountSlice(currentPlan.plan, form.session).countOperationKey : crypto.randomUUID();
      if (form.session.version === 2 && (!currentPlan?.plan || currentPlan.raw !== planRaw.current)) throw new Error("count_plan_changed");
      const request=countRequestFromForm(form,operationKey), guard = requestGuard(request);
      if (form.session.lots.length) {
        checkingRef.current = true; setChecking(true); setNotice({ message: "Checking stock before recording…", tone: "retained" });
        if (!await outsideStillAsShown(form)) return;
        if (!guard(request)) { setNotice({ message: "Something changed while stock was being checked, so nothing was sent. Look over the count, then record it again.", tone: "risk" }); return; }
        setNotice({ message: "", tone: "retained" });
      }
      await operation.submit(request, guard);
    } catch { setNotice({ message: "Check the numbers. An open bottle can’t hold more ml than its size, and sealed bottles must be whole numbers no higher than each line allows.", tone: "risk" }); }
    finally { checkingRef.current = false; setChecking(false); }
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
    if (operation.pending || operation.busy || checking || !form || archiveBlocked || !archiveCurrent()) return;
    if (!currentFormRetained()) { setStorageBlocked(true); setNotice({ message: "This count changed in another tab. Reload the page before clearing it.", tone: "risk" }); return; }
    // This tab may not have heard that another one sent the count: its form is the only way to retry or read what became of it.
    if (!operation.isRetainedCurrent()) { setNotice({ message: "This count was sent from another tab, so it can’t be discarded here. Nothing was changed. Reload the page.", tone: "risk" }); return; }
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
  function retryOperation() {
    if (!canAct||archiveBlocked||!archiveCurrent())return;
    if (operation.journal) void operation.submit(operation.journal.request, requestGuard(operation.journal.request));
  }
  function abandonOperation() {
    if(!canAct||archiveBlocked||!archiveCurrent())return;
    const saved = operation.journal;
    // The refusal holds the numbers that were sent. It is let go only while this tab's form, which holds the same ones, is the saved one.
    if (countAttempt && (!form || attemptMismatch || !currentFormRetained() || !operation.isRetainedCurrent())) {
      setStorageBlocked(true); setNotice({ message: "The saved count changed in another tab or can’t be read, so nothing was discarded. Reload the page.", tone: "risk" }); return;
    }
    try {
      if (saved?.request.action === "begin_count" && saved.request.command.version === 2) resolveRejectedCountSlice(operationStorage(), data.actorUserId, scope, saved.request.operationKey, saved.request.command, saved.status);
      // The database measures from the start of the count, so a count refused as out of date can never be recorded: it is closed
      // before the refusal is let go. Ticking its lines again would only send it to the same answer.
      if (saved?.request.action === "count" && saved.status === "stale" && form) {
        if (!retireCountSession(operationStorage(), data.actorUserId, scope, form.session.sessionId)) { setStorageBlocked(true); setNotice({ message: "The count couldn’t be closed. Your numbers are still saved.", tone: "risk" }); return; }
        setRetired(true); setNotice({ message: "This count was closed because it can’t be recorded any more. Its numbers are kept for reading only. Clear it to start a new count.", tone: "risk" });
      }
      operation.abandonRejected();
    } catch { setStorageBlocked(true); setNotice({ message: "The count plan couldn’t be updated. The earlier attempt is unchanged.", tone: "risk" }); }
  }
  const tails = countGroupTails(lines);
  const recentEntries = form && recent.sessionId === form.session.sessionId
    ? recent.entries.flatMap(entry => { const line = lines.find(item => item.key === entry.key); return line ? [{ ...entry, value: line.value, tail: tails.get(entry.key) }] : []; }) : [];
  const step: 1 | 2 | 3 = !form ? 1 : recorded || progress.complete ? 3 : 2;
  const status: CountEndStatus = retired ? "retired" : recorded ? "recorded" : countAttempt && (operation.journal?.status === "stale" || operation.journal?.status === "conflict") ? "rejected" : operation.busy || (countAttempt && (operation.journal?.status === "prepared" || operation.journal?.status === "uncertain")) ? "pending" : locked ? "blocked" : "editing";
  return { scope, form, formReady: form !== null && reviewsReady === reviewBinding, retired, storageBlocked, unsupportedForm, recorded, checking, locked, reviewLocked,
    ability, canAct, operation, countAttempt, attemptMismatch, archiveBlocked, conflictingForm, notice, setNotice, step, status,
    lines, progress, visibleLines, visibleKeys, walkGroups, walkPlaces, tails, recentEntries, query, setQuery, place, setPlace, view, setView,
    currentFormRetained, review, update, begin, submit, newSession, retryRetaining, abandonUnsaved, retryReading, retryReadingArchive, recoverFrozenAttempt, retryOperation, abandonOperation };
}

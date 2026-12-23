"use client";
import {useWorkspaceAccess,useWorkspaceAllowed} from "./workspace-access";
import {isPilotVisibilityCheck} from "@/lib/pilot/navigation-events";
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import type {CustodyScope} from "@/domains/custody/contract";
import {inStockTurn,takeStockTurn} from "@/domains/custody/stock-turn";
import {createVenueMoveRequest,createVenuePlaceRequest,type VenuePlacesWorkspace} from "@/domains/custody/venue-place-contract";
import {verifiedVenuePlaceSnapshot,captureVenuePlaceSnapshot,assertPendingVenuePlace,beginVenuePlaceSnapshot,settleVenuePlaceSnapshot,saveVenuePlaceDraft,clearVenuePlace,venuePlaceDraftDirty,type VenuePlaceSnapshot,type VenuePlaceDraft,type VenuePlaceRecovery} from "@/domains/custody/venue-place-recovery";
import {captureWorkflowAdmission,assertWorkflowAdmissionCurrent,verifyWorkflowAdmissionDigests,type LocalServiceWork} from "@/domains/custody/workflow-admission";
import {BATCH_WAITING,TAB_BUSY,placeMoveWaits} from "./batch-move/other-work";
import {loadVenuePlaces,submitVenuePlace} from "./venue-places-api";
export function useVenuePlaces(actorUserId:string,input:CustodyScope,externalLocked:boolean,onCommitted:()=>void,getServiceWork?:()=>LocalServiceWork,authority?:VenuePlacesWorkspace){
 const accessCurrent=useWorkspaceAccess(),allowed=useWorkspaceAllowed();
 const{actorId,tenantId,venueId}=input,scope=useMemo(()=>({actorId,tenantId,venueId}),[actorId,tenantId,venueId]),key=`${actorUserId}:${actorId}:${tenantId}:${venueId}`;
 const[loaded,setLoaded]=useState<{key:string;workspace:VenuePlacesWorkspace|null;recovery:VenuePlaceRecovery;authority?:VenuePlacesWorkspace}|null>(null),[active,setActive]=useState(false),[revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[blocked,setBlocked]=useState(false),[confirmed,setConfirmed]=useState(false),[unpersisted,setUnpersisted]=useState<VenuePlaceDraft|null>(null);
 const authorityRef=useRef(authority);useLayoutEffect(()=>{authorityRef.current=authority;},[authority]);
 const serviceWork=useRef(getServiceWork);useLayoutEffect(()=>{serviceWork.current=getServiceWork;},[getServiceWork]);
 const externalLock=useRef(externalLocked);useLayoutEffect(()=>{externalLock.current=externalLocked;},[externalLocked]);
 const epoch=useRef(0),editorRevision=useRef(0),snapshot=useRef<VenuePlaceSnapshot|null>(null),state=useRef<VenuePlaceRecovery|null>(null),sending=useRef(false),loadingRef=useRef(true),unpersistedRef=useRef(false);
 useLayoutEffect(()=>{const invalidate=()=>{epoch.current++;};invalidate();return invalidate;},[key]);
 const recovery=loaded?.key===key?loaded.recovery:null,current=loaded?.key===key&&loaded.workspace?{...loaded,workspace:authority&&loaded.authority!==authority?authority:loaded.workspace}:null;
 useEffect(()=>{const generation=++epoch.current,editor=editorRevision.current,controller=new AbortController();loadingRef.current=true;
 void(async()=>{const workspace=active?await loadVenuePlaces(actorUserId,scope,controller.signal):null;if(generation!==epoch.current)return;const saved=await verifiedVenuePlaceSnapshot(actorUserId,scope);if(generation!==epoch.current||editor!==editorRevision.current||unpersistedRef.current)return;snapshot.current=saved;state.current=saved.value;sending.current=false;loadingRef.current=false;setLoading(false);setLoaded({key,workspace,recovery:saved.value,authority:authorityRef.current});setBusy(false);setBlocked(false);setConfirmed(false);setNotice("");})().catch(()=>{if(generation===epoch.current){loadingRef.current=false;setLoading(false);setBlocked(true);setNotice("Places couldn’t load, so no place change can be sent. Refresh places to try again.");}});
 const invalidate=()=>{epoch.current++;controller.abort();};return invalidate;},[actorUserId,scope,key,revision,active]);
 useEffect(()=>{const change=(event:Event)=>{epoch.current++;if(isPilotVisibilityCheck(event)){sending.current=false;loadingRef.current=false;setLoading(false);setBusy(false);setConfirmed(false);return;}snapshot.current=null;state.current=null;loadingRef.current=true;setLoading(true);setLoaded(null);setConfirmed(false);setRevision(v=>v+1);};window.addEventListener("terroir:session-changed",change);return()=>window.removeEventListener("terroir:session-changed",change);},[]);
 const draft=recovery?(unpersisted??recovery.draft):null,pending=recovery?.journal?.status==="uncertain",dirty=!recovery||loading||blocked||busy||!!pending||!!draft&&venuePlaceDraftDirty(draft);
 useEffect(()=>{const guard=(event:Event)=>{if(dirty)event.preventDefault();},unload=(event:BeforeUnloadEvent)=>{if(dirty){event.preventDefault();event.returnValue="";}};window.addEventListener("terroir:workspace-navigation",guard);window.addEventListener("beforeunload",unload);return()=>{window.removeEventListener("terroir:workspace-navigation",guard);window.removeEventListener("beforeunload",unload);};},[dirty]);
 function restore(next:VenuePlaceRecovery,saved?:VenuePlaceSnapshot){const captured=saved??captureVenuePlaceSnapshot(actorUserId,scope);if(JSON.stringify(captured.value)!==JSON.stringify(next)||!saved&&captured.raw!==JSON.stringify(next))throw new Error("placement_saved_changed");snapshot.current=captured;state.current=captured.value;setLoaded(old=>old?.key===key?{...old,recovery:captured.value}:old);}
 function refresh(){if(!accessCurrent()||sending.current||loadingRef.current||pending||unpersistedRef.current)return;loadingRef.current=true;setLoading(true);setConfirmed(false);setRevision(v=>v+1);}
 /** True only when the edit is on screen and kept on this device. */
 function change(patch:Partial<VenuePlaceDraft>):boolean{const s=state.current;if(!accessCurrent()||!current||!s||sending.current||loadingRef.current||s.journal||blocked)return false;editorRevision.current++;const nextDraft={...(draft??s.draft),...patch},next=saveVenuePlaceDraft(s,nextDraft);setConfirmed(false);if(!next){unpersistedRef.current=true;setUnpersisted(nextDraft);setBlocked(true);setNotice("This device couldn’t save the edit. Your text is still here, but nothing can be sent.");return false;}try{restore(next);setNotice("");return true;}catch{setBlocked(true);return false;}}
 /** Null when the record would refuse these choices, so nothing is kept or sent. */
 function prepare(d:VenuePlaceDraft,workspace:VenuePlacesWorkspace){
  try{
   if(d.mode==="create")return d.parentId?createVenuePlaceRequest(actorUserId,scope,crypto.randomUUID(),workspace,{placeId:crypto.randomUUID(),parentId:d.parentId,placeKind:d.placeKind,name:d.name}):null;
   return d.bottle&&d.packageId&&d.sourcePlaceId&&d.destinationPlaceId?createVenueMoveRequest(actorUserId,scope,crypto.randomUUID(),workspace,d.bottle,d.packageId,d.sourcePlaceId,d.destinationPlaceId,d.reason,confirmed):null;
  }catch{return null;}
 }
 async function send(){
  const s=state.current,original=snapshot.current;
  if(!accessCurrent()||!current||!s||!original||sending.current||loadingRef.current||blocked||externalLocked)return;
  const generation=epoch.current;sending.current=true;setBusy(true);
  // One tab at a time looks at what this device keeps, saves its change and starts sending it.
  const turn=await takeStockTurn(actorUserId,scope);let dispatched=false;
  try{
   if(!accessCurrent()||generation!==epoch.current)return;
   if(turn.state==="busy"){setNotice(TAB_BUSY);return;}
   let retained=original,request=s.journal?.status==="uncertain"?s.journal.request:null;
   if(!request){
    if(s.journal||!confirmed)return;
    if(placeMoveWaits(actorUserId,scope,s.draft)){setNotice(BATCH_WAITING);return;}
    request=prepare(s.draft,current.workspace);
    if(!request){setConfirmed(false);setNotice("This can’t be sent as it is, and nothing was sent. Refresh places, then choose again.");return;}
   }
   const exactRequest=request,makeFrame=()=>({workflow:"placement" as const,actorUserId,scope,request:exactRequest,
    generation:epoch.current,editorRevision:editorRevision.current,...(serviceWork.current?.()??{form:null,failedSave:false})});
   // Capture counterpart bytes once, before either preparation/transport digest.
   const admission=captureWorkflowAdmission(window.localStorage,makeFrame()),editor=editorRevision.current;
   await verifyWorkflowAdmissionDigests(admission);
   if(!accessCurrent()||generation!==epoch.current||editor!==editorRevision.current)return;
   if(!s.journal){
    const next=await beginVenuePlaceSnapshot(original,exactRequest,()=>accessCurrent()&&generation===epoch.current&&!externalLock.current);
    if(!accessCurrent()||generation!==epoch.current)return;if(!next)throw new Error("retained");retained=next;restore(next.value,next);
   }
   setConfirmed(false);
   const outcome=await submitVenuePlace(exactRequest,body=>{
    if(!accessCurrent()||generation!==epoch.current||externalLock.current||retained.raw===null)return false;
    assertWorkflowAdmissionCurrent(admission,window.localStorage,makeFrame(),retained.raw);
    assertPendingVenuePlace(retained,exactRequest,body);dispatched=true;turn.release();return true;
   });
   // Cross-workflow checks are transport admission only. Valid dispatched ACKs
   // still settle their own exact token if the same identity remains active.
   if(!accessCurrent()||generation!==epoch.current)return;if(outcome.status==="blocked")throw new Error("dispatch_blocked");
   const answer=outcome,settled=await inStockTurn(actorUserId,scope,()=>{if(!accessCurrent()||generation!==epoch.current)return;const next=settleVenuePlaceSnapshot(retained,exactRequest,answer);if(!next)throw new Error("retained");restore(next.value,next);});
   if(!accessCurrent()||generation!==epoch.current)return;
   if(!settled.held){setNotice("Another tab is sending something, so the answer couldn’t be saved here. This change is kept: check it again in a moment. It won’t be recorded twice.");return;}
   if(outcome.status==="confirmed")onCommitted();
  }catch{if(accessCurrent()&&generation===epoch.current){setBlocked(true);setNotice(dispatched?"Something changed while this was being sent, so it may not have gone through. Your text is still here. Reload the page to check.":"Something changed on this device first, so nothing was sent just now. Your text is still here. Reload the page before trying again.");}}
  // Refreshing stock renews access, so this send's own lock can't wait on the old access.
  finally{turn.release();if(generation===epoch.current){sending.current=false;setBusy(false);}}
 }

 async function clear(){
  if(!accessCurrent()||!recovery||sending.current||loadingRef.current||blocked)return;
  const generation=epoch.current,shown=recovery,here=()=>accessCurrent()&&generation===epoch.current;sending.current=true;setBusy(true);
  let cleared=false;
  try{
   const done=await inStockTurn(actorUserId,scope,()=>{if(!here())return;const next=clearVenuePlace(shown);if(!next)throw new Error("placement_saved_changed");restore(next);cleared=true;});
   if(!here())return;
   if(done.held)setConfirmed(false);else setNotice("Another tab is sending something, so nothing was cleared. Try again in a moment.");
  }catch{if(here()){setBlocked(true);setNotice("The saved place change was changed in another tab. It is still kept; reload the page.");}}
  finally{if(generation===epoch.current){sending.current=false;setBusy(false);}}
  if(cleared&&here())refresh();
 }
 const activate=useCallback(()=>{setActive(true);return()=>setActive(false);},[]);
 return{allowed,current,draft,pending,dirty,notice,busy,loading,blocked,confirmed,setConfirmed,change,send,clear,refresh,activate,locked:externalLocked||!allowed||loading||busy||blocked||!!recovery?.journal};
}

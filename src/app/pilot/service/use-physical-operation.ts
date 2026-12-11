"use client";
import {startTransition,useEffect,useRef,useState,useLayoutEffect} from "react";
import type {StockWorkspace} from "@/domains/custody/stock-read";
import {prepareCountDispatch,countDispatchCurrent} from "@/domains/custody/count-dispatch";
import {canonicalPhysicalRequest,type PhysicalRequest} from "@/domains/custody/physical-request";
import {assertPhysicalSnapshot,clearPhysicalSnapshot,freezePhysicalSnapshot,settlePhysicalSnapshot,readPhysicalJournalSnapshot,type PhysicalSnapshot,type PhysicalJournal,type RecoveryStorage} from "@/domains/custody/physical-recovery";
import {useWorkspaceAccess} from "./workspace-access";
import {sendPhysicalRequest} from "./physical-client-api";
export function operationStorage():RecoveryStorage|null{try{return window.localStorage;}catch{return null;}}
export function usePhysicalOperation(workspace:StockWorkspace,channel:"service"|"count",onConfirmed:(request?:PhysicalRequest)=>void){
 const accessCurrent=useWorkspaceAccess();
 const {actorUserId,scope:{actorId,tenantId,venueId}}=workspace;
 const [presentation,setPresentation]=useState<{journal:PhysicalJournal|null;snapshot:PhysicalSnapshot|null}>({journal:null,snapshot:null}),[notice,setNotice]=useState(""),[blocked,setBlocked]=useState(true),[busy,setBusy]=useState(false);
 const {journal,snapshot:displayedSnapshot}=presentation;
 const busyRef=useRef(false),generation=useRef(0),snapshot=useRef<PhysicalSnapshot|null>(null),callback=useRef(onConfirmed);
 useEffect(()=>{callback.current=onConfirmed;},[onConfirmed]);
 useLayoutEffect(()=>{
  const invalidate=()=>{generation.current++;};invalidate();busyRef.current=false;
  try{const token=readPhysicalJournalSnapshot(operationStorage(),actorUserId,{actorId,tenantId,venueId},channel);snapshot.current=token;startTransition(()=>{setBusy(false);setBlocked(false);setPresentation({journal:token.journal,snapshot:token});setNotice("");});}
  catch{snapshot.current=null;startTransition(()=>{setBusy(false);setBlocked(true);setPresentation({journal:null,snapshot:null});setNotice("Recovery storage is unavailable or damaged. No new operation can start.");});}
  return invalidate;
 },[actorUserId,actorId,tenantId,venueId,channel]);
 useEffect(()=>{if(accessCurrent()){busyRef.current=false;startTransition(()=>setBusy(false));}},[accessCurrent]);
 function restore(token:PhysicalSnapshot,storage:RecoveryStorage|null){assertPhysicalSnapshot(storage,token);snapshot.current=token;setPresentation({journal:token.journal,snapshot:token});}
 async function submit(request:PhysicalRequest,beforeDispatch?:(outgoing:PhysicalRequest)=>boolean,finalTransportOnly?:(outgoing:PhysicalRequest,pending:PhysicalSnapshot)=>boolean){
  const expected=snapshot.current;if(!accessCurrent()||busyRef.current||blocked||!expected)return;
  if(journal?.status==="confirmed"&&journal.canonicalRequest===canonicalPhysicalRequest(request)){setNotice("Matching receipt already retained.");return;}
  if(journal&&["stale","conflict"].includes(journal.status)){setNotice("Resolve the rejected attempt before another request.");return;}
  const epoch=generation.current,storage=operationStorage(),guard=(outgoing:PhysicalRequest=request)=>accessCurrent()&&epoch===generation.current&&(beforeDispatch?beforeDispatch(outgoing)===true:true);
  busyRef.current=true;setBusy(true);
  try{
   let pending:PhysicalSnapshot,pendingRequest:PhysicalRequest=request;let outcome;
   if(channel==="count"){
    const token=await prepareCountDispatch(storage,request,expected,guard);if(!accessCurrent()||epoch!==generation.current)return;
    restore(token.snapshot,storage);pending=token.snapshot;pendingRequest=token.request;
    outcome=await sendPhysicalRequest(token.request,{token,guard:()=>countDispatchCurrent(storage,token,()=>guard(token.request))});
   }else{
    const prepared=freezePhysicalSnapshot(storage,expected,request);
    if(prepared.journal?.status==="confirmed"){restore(prepared,storage);setNotice("Matching receipt already retained.");return;}
    pending=settlePhysicalSnapshot(storage,prepared,request,"uncertain");pendingRequest=pending.journal!.request;restore(pending,storage);setNotice("Submitting the retained operation…");
    outcome=await sendPhysicalRequest(pendingRequest,undefined,()=>guard(pendingRequest)&&(!finalTransportOnly||finalTransportOnly(pendingRequest,pending)===true));
   }
   // Obsolete generations never read or mutate any recovery journal after ACK.
   if(!accessCurrent()||epoch!==generation.current)return;
   if(outcome.kind==="blocked")throw new Error("dispatch_blocked");
   if(!guard(pendingRequest))throw new Error("review_changed");
   const next=settlePhysicalSnapshot(storage,pending,pendingRequest,outcome.kind,outcome.kind==="confirmed"?outcome.receipt:undefined);
   restore(next,storage);
   setNotice(next.journal?.status==="confirmed"?(request.action==="begin_count"?"Count snapshot retained. Stock has not changed.":request.action==="materialize"?"Physical bottle identities prepared. Stock has not changed.":"Matching receipt found. Stock recorded.")
    :next.journal?.status==="uncertain"?"The response is uncertain. Retry the retained operation to check its receipt.":"The server rejected this snapshot. Review and resolve it before another operation.");
   if(next.journal?.status==="confirmed")callback.current(next.journal.request);
  }catch{if(accessCurrent()&&epoch===generation.current){setBlocked(true);setNotice(channel==="count"?"Count recovery changed or failed verification. No further request can send; reload to recover its unchanged bytes.":"Receipt recovery storage changed or failed. Keep this attempt and retry its original identity after recovery.");}}
  finally{if(accessCurrent()&&epoch===generation.current){busyRef.current=false;setBusy(false);}}
 }
 function abandonRejected(){if(!accessCurrent()||busyRef.current||!snapshot.current)return;try{const next=clearPhysicalSnapshot(operationStorage(),snapshot.current);restore(next,operationStorage());setNotice("Rejected attempt cleared. Refresh before making a new observation.");callback.current();}catch{setBlocked(true);setNotice("The attempt remains retained. Recovery storage could not confirm removal.");}}
 function isRetainedCurrent(){try{if(!accessCurrent()||!snapshot.current)return false;assertPhysicalSnapshot(operationStorage(),snapshot.current);return true;}catch{return false;}}
 return {journal,snapshot:displayedSnapshot,notice,blocked,busy,submit,abandonRejected,isRetainedCurrent,pending:journal!==null&&journal.status!=="confirmed"};
}

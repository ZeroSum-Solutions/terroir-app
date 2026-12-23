"use client";
import {startTransition,useEffect,useRef,useState,useLayoutEffect} from "react";
import type {StockWorkspace} from "@/domains/custody/stock-read";
import {prepareCountDispatch,countDispatchCurrent} from "@/domains/custody/count-dispatch";
import {canonicalPhysicalRequest,type PhysicalRequest} from "@/domains/custody/physical-request";
import {assertPhysicalSnapshot,clearPhysicalSnapshot,freezePhysicalSnapshot,settlePhysicalSnapshot,readPhysicalJournalSnapshot,physicalRecoveryKey,type PhysicalSnapshot,type PhysicalJournal,type RecoveryStorage} from "@/domains/custody/physical-recovery";
import {takeStockTurn} from "@/domains/custody/stock-turn";
import {useWorkspaceAccess} from "./workspace-access";
import {sendPhysicalRequest} from "./physical-client-api";
import {COMP_DISCARDED,COMP_NOTICE,REFUSED,REFUSED_AGAIN,UNCONFIRMED} from "./write-off/write-off-words";
export function operationStorage():RecoveryStorage|null{try{return window.localStorage;}catch{return null;}}
export function usePhysicalOperation(workspace:StockWorkspace,channel:"service"|"count",onConfirmed:(request?:PhysicalRequest)=>void){
 const accessCurrent=useWorkspaceAccess();
 const {actorUserId,scope:{actorId,tenantId,venueId}}=workspace;
 const [presentation,setPresentation]=useState<{journal:PhysicalJournal|null;snapshot:PhysicalSnapshot|null}>({journal:null,snapshot:null}),[notice,setNotice]=useState(""),[blocked,setBlocked]=useState(true),[busy,setBusy]=useState(false);
 /** Why the server refused the entry shown, while this page stays open. */
 const [refusal,setRefusal]=useState<{operationKey:string;code:string}|null>(null);
 const {journal,snapshot:displayedSnapshot}=presentation;
 const busyRef=useRef(false),generation=useRef(0),snapshot=useRef<PhysicalSnapshot|null>(null),callback=useRef(onConfirmed);
 useEffect(()=>{callback.current=onConfirmed;},[onConfirmed]);
 useLayoutEffect(()=>{
  const invalidate=()=>{generation.current++;};invalidate();busyRef.current=false;
  try{const token=readPhysicalJournalSnapshot(operationStorage(),actorUserId,{actorId,tenantId,venueId},channel);snapshot.current=token;startTransition(()=>{setBusy(false);setBlocked(false);setPresentation({journal:token.journal,snapshot:token});setNotice("");});}
  catch{snapshot.current=null;startTransition(()=>{setBusy(false);setBlocked(true);setPresentation({journal:null,snapshot:null});setNotice("This device can’t read its saved entries, so nothing new can be sent. Reload the page.");});}
  return invalidate;
 },[actorUserId,actorId,tenantId,venueId,channel]);
 // Another window on this device may send or confirm the shared service entry. An idle window adopts what is
 // stored, so it never calls a recorded entry unsent, and reloads stock once that entry is confirmed: the levels
 // shown here are from before it, and nothing can be entered until they catch up. Counts keep their own stricter cross-window checks.
 useEffect(()=>{
  if(channel!=="service")return;
  const scope={actorId,tenantId,venueId},key=physicalRecoveryKey(actorUserId,scope,channel);
  const adopt=(event:StorageEvent)=>{
   if(event.key!==null&&event.key!==key||busyRef.current||!snapshot.current)return;
   try{const token=readPhysicalJournalSnapshot(operationStorage(),actorUserId,scope,channel);if(token.raw===snapshot.current.raw)return;snapshot.current=token;setPresentation({journal:token.journal,snapshot:token});setNotice("");if(token.journal?.status==="confirmed")callback.current(token.journal.request);}
   catch{/* The next send still compares with what is stored and refuses. */}
  };
  window.addEventListener("storage",adopt);return()=>window.removeEventListener("storage",adopt);
 },[actorUserId,actorId,tenantId,venueId,channel]);
 useEffect(()=>{if(accessCurrent()){busyRef.current=false;startTransition(()=>{setBusy(false);setNotice(shown=>shown==="Sending…"?UNCONFIRMED:shown);});}},[accessCurrent]);
 function restore(token:PhysicalSnapshot,storage:RecoveryStorage|null){assertPhysicalSnapshot(storage,token);snapshot.current=token;setPresentation({journal:token.journal,snapshot:token});}
 /** True only when this very request was answered as recorded, to the window that is still waiting for it. */
 async function submit(request:PhysicalRequest,beforeDispatch?:(outgoing:PhysicalRequest)=>boolean,finalTransportOnly?:(outgoing:PhysicalRequest,pending:PhysicalSnapshot)=>boolean,maybeSent=false):Promise<boolean|void>{
  const expected=snapshot.current;if(!accessCurrent()||busyRef.current||blocked||!expected)return;
  if(journal?.status==="confirmed"&&journal.canonicalRequest===canonicalPhysicalRequest(request)){setNotice("Already recorded.");return;}
  if(journal&&["stale","conflict"].includes(journal.status)){setNotice("Deal with the refused entry above before sending another.");return;}
  const epoch=generation.current,storage=operationStorage(),guard=(outgoing:PhysicalRequest=request)=>accessCurrent()&&epoch===generation.current&&(beforeDispatch?beforeDispatch(outgoing)===true:true);
  busyRef.current=true;setBusy(true);
  try{
   // A request sent before may be recorded, so a refusal of the request itself doesn't settle it.
   const sentBefore=maybeSent||expected.journal?.status==="uncertain"&&expected.journal.canonicalRequest===canonicalPhysicalRequest(request);
   let pending:PhysicalSnapshot,pendingRequest:PhysicalRequest=request;let outcome;
   if(channel==="count"){
    const token=await prepareCountDispatch(storage,request,expected,guard);if(!accessCurrent()||epoch!==generation.current)return;
    restore(token.snapshot,storage);pending=token.snapshot;pendingRequest=token.request;
    outcome=await sendPhysicalRequest(token.request,{token,guard:()=>countDispatchCurrent(storage,token,()=>guard(token.request))});
   }else{
    const prepared=freezePhysicalSnapshot(storage,expected,request);
    if(prepared.journal?.status==="confirmed"){restore(prepared,storage);setNotice("Already recorded.");return;}
    pending=settlePhysicalSnapshot(storage,prepared,request,"uncertain");pendingRequest=pending.journal!.request;restore(pending,storage);setNotice("Sending…");
    outcome=await sendPhysicalRequest(pendingRequest,undefined,()=>guard(pendingRequest)&&(!finalTransportOnly||finalTransportOnly(pendingRequest,pending)===true));
   }
   // Obsolete generations never read or mutate any recovery journal after ACK.
   if(!accessCurrent()||epoch!==generation.current)return;
   if(outcome.kind==="blocked")throw new Error("dispatch_blocked");
   const refused=channel==="service"&&outcome.kind==="refused",kind=outcome.kind==="refused"?refused&&!sentBefore?"conflict":"uncertain":outcome.kind;
   // Service entries share one turn with batches and place changes; the sender gave its own turn up when the request left.
   const turn=channel==="service"?await takeStockTurn(actorUserId,{actorId,tenantId,venueId}):null;
   let next:PhysicalSnapshot;
   try{
    if(turn&&(!accessCurrent()||epoch!==generation.current))return;
    if(!guard(pendingRequest))throw new Error("review_changed");
    next=settlePhysicalSnapshot(storage,pending,pendingRequest,kind,outcome.kind==="confirmed"?outcome.receipt:undefined);
    restore(next,storage);
   }finally{turn?.release();}
   setRefusal("code" in outcome&&outcome.code?{operationKey:request.operationKey,code:outcome.code}:null);
   setNotice(refused&&(sentBefore||request.action!=="comp")?sentBefore?REFUSED_AGAIN:REFUSED:request.action==="comp"&&next.journal&&next.journal.status!=="prepared"?COMP_NOTICE[next.journal.status]:next.journal?.status==="confirmed"?(request.action==="begin_count"?"Count started. Stock has not changed yet.":request.action==="materialize"?"Bottles set up. Stock has not changed.":"Recorded.")
    :next.journal?.status==="uncertain"?UNCONFIRMED:next.journal?.status==="stale"?"Not recorded: stock changed since you started. Discard it and reload to try again.":"Not recorded: this entry doesn’t match what is stored. Discard it and reload to try again.");
   if(next.journal?.status==="confirmed"){callback.current(next.journal.request);return true;}
  }catch{if(accessCurrent()&&epoch===generation.current&&!settledElsewhere(request)){setBlocked(true);setNotice(channel==="count"?"The saved count changed in another tab or couldn’t be checked. Nothing more can be sent; reload the page to get it back.":"This device couldn’t keep track of the entry. It is still saved; reload the page, then check and send again.");}}
  finally{if(accessCurrent()&&epoch===generation.current){busyRef.current=false;setBusy(false);}}
 }
 /** Another window sent the same saved service entry and stored its answer first: take that answer instead of blocking. */
 function settledElsewhere(request:PhysicalRequest){
  if(channel!=="service")return false;
  try{const storage=operationStorage(),token=readPhysicalJournalSnapshot(storage,actorUserId,{actorId,tenantId,venueId},channel),stored=token.journal;
   if(!stored||!["confirmed","stale","conflict"].includes(stored.status)||stored.canonicalRequest!==canonicalPhysicalRequest(request))return false;
   restore(token,storage);setNotice(request.action==="comp"&&stored.status!=="prepared"?COMP_NOTICE[stored.status]:stored.status==="confirmed"?"Recorded.":"");if(stored.status==="confirmed")callback.current(stored.request);return true;
  }catch{return false;}
 }
 function abandonRejected(){if(!accessCurrent()||busyRef.current||!snapshot.current)return;try{const comp=snapshot.current.journal?.request.action==="comp",next=clearPhysicalSnapshot(operationStorage(),snapshot.current);restore(next,operationStorage());setNotice(comp?COMP_DISCARDED:"Discarded. Stock is reloading; enter it again once it shows.");callback.current();}catch{setBlocked(true);setNotice("The entry is still saved; this device couldn’t remove it. Reload the page.");}}
 function isRetainedCurrent(){try{if(!accessCurrent()||!snapshot.current)return false;assertPhysicalSnapshot(operationStorage(),snapshot.current);return true;}catch{return false;}}
 return {journal,refusal,snapshot:displayedSnapshot,notice,blocked,busy,submit,abandonRejected,isRetainedCurrent,pending:journal!==null&&journal.status!=="confirmed"};
}

"use client";
import {startTransition,useEffect,useRef,useState,useLayoutEffect} from "react";
import type {StockWorkspace} from "@/domains/custody/stock-read";
import {prepareCountDispatch,countDispatchCurrent,countRequestSha256,COUNT_NOT_ADMITTED,COUNT_TURN_BUSY} from "@/domains/custody/count-dispatch";
import {canonicalPhysicalRequest,type PhysicalRequest} from "@/domains/custody/physical-request";
import {assertPhysicalSnapshot,clearPhysicalSnapshot,freezePhysicalSnapshot,settlePhysicalSnapshot,readPhysicalJournalSnapshot,physicalRecoveryKey,type PhysicalSnapshot,type PhysicalJournal,type RecoveryStorage} from "@/domains/custody/physical-recovery";
import {inStockTurn} from "@/domains/custody/stock-turn";
import {countHeldBy,COUNT_HELD,TAB_BUSY} from "./batch-move/other-work";
import {useWorkspaceAccess} from "./workspace-access";
import {sendPhysicalRequest} from "./physical-client-api";
const ANSWER_UNSAVED="Another tab is sending something, so the answer couldn’t be saved here. The entry is kept: check and send again in a moment. It won’t be recorded twice.";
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
 useEffect(()=>{if(accessCurrent()){busyRef.current=false;startTransition(()=>setBusy(false));}},[accessCurrent]);
 function restore(token:PhysicalSnapshot,storage:RecoveryStorage|null){assertPhysicalSnapshot(storage,token);snapshot.current=token;setPresentation({journal:token.journal,snapshot:token});}
 async function submit(request:PhysicalRequest,beforeDispatch?:(outgoing:PhysicalRequest)=>boolean,finalTransportOnly?:(outgoing:PhysicalRequest,pending:PhysicalSnapshot)=>boolean){
  const expected=snapshot.current;if(!accessCurrent()||busyRef.current||blocked||!expected)return;
  if(journal?.status==="confirmed"&&journal.canonicalRequest===canonicalPhysicalRequest(request)){setNotice("Already recorded.");return;}
  if(journal&&["stale","conflict"].includes(journal.status)){setNotice("Deal with the refused entry above before sending another.");return;}
  const epoch=generation.current,storage=operationStorage(),guard=(outgoing:PhysicalRequest=request)=>accessCurrent()&&epoch===generation.current&&(beforeDispatch?beforeDispatch(outgoing)===true:true);
  busyRef.current=true;setBusy(true);
  try{
   let pending:PhysicalSnapshot,pendingRequest:PhysicalRequest=request;let outcome;
   if(channel==="count"){
    const token=await prepareCountDispatch(storage,request,expected,guard,countRequestSha256,outgoing=>countHeldBy(outgoing,workspace)===null);if(!accessCurrent()||epoch!==generation.current)return;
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
   if(outcome.kind==="blocked")throw new Error("dispatch_blocked");const kind=outcome.kind,receipt=outcome.kind==="confirmed"?outcome.receipt:undefined;
   // Entries, counts, batches and place changes share one turn; the sender gave its own turn up when the request left.
   const settled=await inStockTurn(actorUserId,{actorId,tenantId,venueId},()=>{
    if(!accessCurrent()||epoch!==generation.current)return null;
    if(!guard(pendingRequest))throw new Error("review_changed");
    const next=settlePhysicalSnapshot(storage,pending,pendingRequest,kind,receipt);
    restore(next,storage);return next;
   });
   if(!settled.held){if(accessCurrent()&&epoch===generation.current)setNotice(ANSWER_UNSAVED);return;}
   const next=settled.value;if(!next)return;
   setNotice(next.journal?.status==="confirmed"?(request.action==="begin_count"?"Count started. Stock has not changed yet.":request.action==="materialize"?"Bottles set up. Stock has not changed.":"Recorded.")
    :next.journal?.status==="uncertain"?"We couldn’t confirm this was recorded. Check and send again: it won’t be recorded twice.":next.journal?.status==="stale"?"Not recorded: stock changed since you started. Discard it and reload to try again.":"Not recorded: this entry doesn’t match what is stored. Discard it and reload to try again.");
   if(next.journal?.status==="confirmed")callback.current(next.journal.request);
  }catch(error){
   const held=channel==="count"&&error instanceof Error?error.message:"";
   if(accessCurrent()&&epoch===generation.current&&[COUNT_TURN_BUSY,COUNT_NOT_ADMITTED].includes(held)){setNotice(held===COUNT_TURN_BUSY?TAB_BUSY:COUNT_HELD[countHeldBy(request,workspace)??"setup"]);return;}
   if(accessCurrent()&&epoch===generation.current&&!settledElsewhere(request)){setBlocked(true);setNotice(channel==="count"?"The saved count changed in another tab or couldn’t be checked. Nothing more can be sent; reload the page to get it back.":"This device couldn’t keep track of the entry. It is still saved; reload the page, then check and send again.");}}
  finally{if(accessCurrent()&&epoch===generation.current){busyRef.current=false;setBusy(false);}}
 }
 /** Another window sent the same saved service entry and stored its answer first: take that answer instead of blocking. */
 function settledElsewhere(request:PhysicalRequest){
  if(channel!=="service")return false;
  try{const storage=operationStorage(),token=readPhysicalJournalSnapshot(storage,actorUserId,{actorId,tenantId,venueId},channel),stored=token.journal;
   if(!stored||!["confirmed","stale","conflict"].includes(stored.status)||stored.canonicalRequest!==canonicalPhysicalRequest(request))return false;
   restore(token,storage);setNotice(stored.status==="confirmed"?"Recorded.":"");if(stored.status==="confirmed")callback.current(stored.request);return true;
  }catch{return false;}
 }
 /** `before` runs in the same turn, right before the refused entry goes; false leaves everything as it is. */
 async function abandonRejected(before:()=>boolean=()=>true){
  if(!accessCurrent()||busyRef.current||!snapshot.current)return;
  const epoch=generation.current,expected=snapshot.current,current=()=>accessCurrent()&&epoch===generation.current;
  busyRef.current=true;setBusy(true);
  try{
   const discarded=await inStockTurn(actorUserId,{actorId,tenantId,venueId},()=>{if(!current()||!before())return false;restore(clearPhysicalSnapshot(operationStorage(),expected),operationStorage());return true;});
   if(!current())return;
   if(!discarded.held)setNotice("Another tab is sending something, so nothing was discarded. Try again in a moment.");
   else if(discarded.value){setNotice("Discarded. Stock is reloading; enter it again once it shows.");callback.current();}
  }catch{if(current()){setBlocked(true);setNotice("The entry is still saved; this device couldn’t remove it. Reload the page.");}}
  finally{if(current()){busyRef.current=false;setBusy(false);}}
 }
 function isRetainedCurrent(){try{if(!accessCurrent()||!snapshot.current)return false;assertPhysicalSnapshot(operationStorage(),snapshot.current);return true;}catch{return false;}}
 return {journal,snapshot:displayedSnapshot,notice,blocked,busy,submit,abandonRejected,isRetainedCurrent,pending:journal!==null&&journal.status!=="confirmed"};
}

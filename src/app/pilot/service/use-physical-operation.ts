"use client";
import {startTransition,useCallback,useEffect,useRef,useState,useLayoutEffect} from "react";
import type {StockWorkspace} from "@/domains/custody/stock-read";
import {prepareCountDispatch,countDispatchCurrent} from "@/domains/custody/count-dispatch";
import {canonicalPhysicalRequest,type PhysicalRequest} from "@/domains/custody/physical-request";
import {beginAttempt,beginClearing,endClearing,isConfirmedKey,noteConfirmed,readLastConfirmed,startClearWait,undoAttempt,type AnswerEffect,type ClearReason,type ServiceAnswer} from "@/domains/custody/service-attempts";
import {settleAnswer,type SentStorage} from "@/domains/custody/service-sent";
import {assertPhysicalSnapshot,clearPhysicalSnapshot,settlePhysicalSnapshot,readPhysicalJournalSnapshot,physicalRecoveryKey,type PhysicalSnapshot,type PhysicalJournal,type RecoveryStorage} from "@/domains/custody/physical-recovery";
import {stockTurnsSupported,waitForStockTurn} from "@/domains/custody/stock-turn";
import {useWorkspaceAccess} from "./workspace-access";
import {sendPhysicalRequest} from "./physical-client-api";
import {ANSWER_WAITS,CLEARED,CLEARED_RECORDED,CLEARING_LEFT,COMP_DISCARDED,COMP_NOTICE,FOUND_RECORDED,RECORDED_AFTER_ALL,RECORDING_OFF,REFUSED,REFUSED_AGAIN,SETUP_CLEARED,SETUP_DISCARDED,SETUP_REFUSED,UNCONFIRMED} from "./write-off/write-off-words";
export function operationStorage():SentStorage|null{try{return window.localStorage;}catch{return null;}}
const canonical=canonicalPhysicalRequest;
/** What to say about a service entry as stored now. */
function serviceNotice(journal:PhysicalJournal,effect:AnswerEffect,refused:boolean):string{
 const {status,request}=journal;if(journal.rejected)return REFUSED_AGAIN;
 if(refused&&effect==="conflict"&&request.action!=="comp")return REFUSED;
 if(request.action==="comp"&&status!=="prepared")return COMP_NOTICE[status];
 if(status==="stale"&&request.action==="materialize")return SETUP_REFUSED;
 return status==="confirmed"?request.action==="materialize"?"Bottles set up. Stock has not changed.":"Recorded.":status==="stale"?"Not recorded: stock changed since you started. Discard it and reload to try again."
  :status==="conflict"?"Not recorded: this entry doesn’t match what is stored. Discard it and reload to try again.":UNCONFIRMED;
}
/** What to say once an entry is let go. Only a definite refusal makes entering it again safe to suggest. */
function clearedNotice({request:{action},clearing}:PhysicalJournal):string{
 if(clearing==="recorded")return CLEARED_RECORDED;if(action==="comp")return COMP_DISCARDED;
 if(clearing==="absent")return action==="materialize"?SETUP_CLEARED:CLEARED;
 return action==="materialize"?SETUP_DISCARDED:"Discarded. Stock is reloading; enter it again once it shows.";
}
export function usePhysicalOperation(workspace:StockWorkspace,channel:"service"|"count",onConfirmed:(request?:PhysicalRequest)=>void){
 const accessCurrent=useWorkspaceAccess();
 const {actorUserId,scope:{actorId,tenantId,venueId}}=workspace;
 const [presentation,setPresentation]=useState<{journal:PhysicalJournal|null;snapshot:PhysicalSnapshot|null}>({journal:null,snapshot:null}),[notice,setNotice]=useState(""),[blocked,setBlocked]=useState(true),[busy,setBusy]=useState(false);
 /** Why the server refused the entry shown, while this page stays open. */
 const [refusal,setRefusal]=useState<{operationKey:string;code:string}|null>(null);
 const {journal,snapshot:displayedSnapshot}=presentation;
 /** Changes with every entry recorded from this device, in any tab. Service only. */
 const [lastConfirmed,setLastConfirmed]=useState<string|null>(null),confirmedRef=useRef<string|null>(null);
 const busyRef=useRef(false),generation=useRef(0),snapshot=useRef<PhysicalSnapshot|null>(null),callback=useRef(onConfirmed);
 useEffect(()=>{callback.current=onConfirmed;},[onConfirmed]);
 useLayoutEffect(()=>{
  const invalidate=()=>{generation.current++;};invalidate();busyRef.current=false;
  try{const token=readPhysicalJournalSnapshot(operationStorage(),actorUserId,{actorId,tenantId,venueId},channel);snapshot.current=token;const last=channel==="service"?readLastConfirmed(operationStorage(),actorUserId,{actorId,tenantId,venueId}):null;confirmedRef.current=last;startTransition(()=>{setLastConfirmed(last);setBusy(false);setBlocked(false);setPresentation({journal:token.journal,snapshot:token});setNotice("");});}
  catch{snapshot.current=null;startTransition(()=>{setBusy(false);setBlocked(true);setPresentation({journal:null,snapshot:null});setNotice("This device can’t read its saved entries, so nothing new can be sent. Reload the page.");});}
  return invalidate;
 },[actorUserId,actorId,tenantId,venueId,channel]);
 // Another window on this device may send or confirm the shared service entry. An idle window takes over what is
 // stored, so it never calls a recorded entry unsent, and reloads stock once anything was recorded: the levels shown
 // here are from before it, and nothing can be entered until they catch up. It looks when it is told, when access is
 // renewed and after its own request, so nothing missed meanwhile stays missed. Counts keep their own stricter checks.
 const adopt=useCallback(():{journal:PhysicalJournal|null;raw:string|null;changed:boolean;recorded:boolean}|null=>{
  if(channel!=="service"||!snapshot.current)return null;
  try{
   const scope={actorId,tenantId,venueId},storage=operationStorage(),token=readPhysicalJournalSnapshot(storage,actorUserId,scope,channel),last=readLastConfirmed(storage,actorUserId,scope);
   const changed=token.raw!==snapshot.current.raw,recorded=last!==confirmedRef.current||changed&&token.journal?.status==="confirmed";
   if(changed){snapshot.current=token;setPresentation({journal:token.journal,snapshot:token});setNotice("");}
   if(last!==confirmedRef.current){confirmedRef.current=last;setLastConfirmed(last);}
   if(recorded)callback.current(token.journal?.status==="confirmed"?token.journal.request:undefined);
   return {journal:token.journal,raw:token.raw,changed,recorded};
  }catch{return null;/* The next send still compares with what is stored and refuses. */}
 },[actorUserId,actorId,tenantId,venueId,channel]);
 useEffect(()=>{
  if(channel!=="service")return;
  const scope={actorId,tenantId,venueId},key=physicalRecoveryKey(actorUserId,scope,channel);
  const heard=(event:StorageEvent)=>{if((event.key===null||event.key===key||isConfirmedKey(event.key,actorUserId,scope))&&!busyRef.current)adopt();};
  window.addEventListener("storage",heard);return()=>window.removeEventListener("storage",heard);
 },[actorUserId,actorId,tenantId,venueId,channel,adopt]);
 useEffect(()=>{if(accessCurrent()){busyRef.current=false;startTransition(()=>{setBusy(false);setNotice(shown=>shown==="Sending…"?UNCONFIRMED:shown);adopt();});}},[accessCurrent,adopt]);
 function restore(token:PhysicalSnapshot,storage:RecoveryStorage|null){assertPhysicalSnapshot(storage,token);snapshot.current=token;setPresentation({journal:token.journal,snapshot:token});}
 function recorded(note:string){confirmedRef.current=readLastConfirmed(operationStorage(),actorUserId,{actorId,tenantId,venueId});setLastConfirmed(note);}
 const idle=()=>{busyRef.current=false;setBusy(false);};
 /**
  * True only when this very request was answered as recorded, to the window that is still waiting for it. For a service
  * entry, `lastCheck` runs right before it leaves; when it says no, nothing is sent and what was stored is put back.
  */
 async function submit(request:PhysicalRequest,beforeDispatch?:(outgoing:PhysicalRequest)=>boolean,lastCheck?:(outgoing:PhysicalRequest,pending:PhysicalSnapshot)=>boolean,sentBefore=0):Promise<boolean|void>{
  const expected=snapshot.current;if(!accessCurrent()||busyRef.current||blocked||!expected)return;
  if(channel==="service"&&!stockTurnsSupported()){setNotice(RECORDING_OFF);return;}
  if(expected.journal?.status==="confirmed"&&expected.journal.canonicalRequest===canonical(request)){setNotice("Already recorded.");return;}
  if(expected.journal&&["stale","conflict"].includes(expected.journal.status)){setNotice("Deal with the refused entry above before sending another.");return;}
  const epoch=generation.current,storage=operationStorage(),guard=(outgoing:PhysicalRequest=request)=>accessCurrent()&&epoch===generation.current&&(beforeDispatch?beforeDispatch(outgoing)===true:true);
  const current=()=>accessCurrent()&&epoch===generation.current;
  busyRef.current=true;setBusy(true);
  try{return channel==="count"?await sendCount():await sendService();}
  catch{if(current()){setBlocked(true);setNotice(channel==="count"?"The saved count changed in another tab or couldn’t be checked. Nothing more can be sent; reload the page to get it back.":"This device couldn’t keep track of the entry. It is still saved; reload the page, then check and send again.");}}
  finally{if(current())idle();}

  async function sendService():Promise<boolean|void>{
   // From here until the request leaves, nothing waits, so no other tab can come in between.
   const sent=beginAttempt(storage,expected!,request,sentBefore);let back:PhysicalSnapshot|null=null;restore(sent,storage);setNotice("Sending…");
   const leave=()=>{let go=false;try{go=guard(request)&&(!lastCheck||lastCheck(sent.journal!.request,sent)===true);}catch{/* Not sent. */}if(!go)back=undoAttempt(storage,sent,expected!);return go;};
   const outcome=await sendPhysicalRequest(sent.journal!.request,undefined,leave);
   // Obsolete generations never read or mutate any recovery journal after ACK.
   if(!current())return;
   if(outcome.kind==="blocked"){if(!back)throw new Error("dispatch_blocked");const stored=readPhysicalJournalSnapshot(storage,actorUserId,{actorId,tenantId,venueId},channel);restore(stored,storage);setNotice("");return;}
   // Tabs settle in turn too; this one gave its own turn up when the request left. The answer is kept here until it has
   // one, and what is stored is read again then: another tab may have sent the request again meanwhile.
   const turn=await waitForStockTurn(actorUserId,{actorId,tenantId,venueId},current,()=>setNotice(ANSWER_WAITS));if(!turn)return;let effect:AnswerEffect,next:PhysicalSnapshot,note:string|null;
   try{
    if(turn.state!=="held"){setNotice(RECORDING_OFF);return;}
    ({effect,snapshot:next,note}=settleAnswer(storage,readPhysicalJournalSnapshot(storage,actorUserId,{actorId,tenantId,venueId},channel),sent,outcome as ServiceAnswer));
    if(note!==null)recorded(note);
    restore(next,storage);
   }finally{turn.release();}
   const mine=next.journal?.canonicalRequest===canonical(request),confirmed=outcome.kind==="confirmed"||mine&&next.journal!.status==="confirmed";
   setRefusal(effect!=="adopt"&&"code" in outcome&&outcome.code?{operationKey:request.operationKey,code:outcome.code}:null);
   setNotice(mine?serviceNotice(next.journal!,effect,outcome.kind==="refused"):effect==="recorded-elsewhere"?RECORDED_AFTER_ALL:"");
   // Free before stock is read again: that ends this window's current access, and only a current one is cleared below.
   // What other tabs stored meanwhile was not heard while this one was busy.
   idle();if(confirmed)callback.current(request);else adopt();
   return effect==="confirmed"||undefined;
  }
  async function sendCount():Promise<boolean|void>{
   const token=await prepareCountDispatch(storage,request,expected!,guard);if(!current())return;
   restore(token.snapshot,storage);
   const outcome=await sendPhysicalRequest(token.request,{token,guard:()=>countDispatchCurrent(storage,token,()=>guard(token.request))});
   if(!current())return;
   if(outcome.kind==="blocked"||!guard(token.request))throw new Error("dispatch_blocked");
   const next=settlePhysicalSnapshot(storage,token.snapshot,token.request,outcome.kind==="refused"?"uncertain":outcome.kind,outcome.kind==="confirmed"?outcome.receipt:undefined);
   restore(next,storage);
   setNotice(next.journal?.status==="confirmed"?(request.action==="begin_count"?"Count started. Stock has not changed yet.":"Recorded."):next.journal?.status==="uncertain"?UNCONFIRMED:next.journal?.status==="stale"?"Not recorded: stock changed since you started. Discard it and reload to try again.":"Not recorded: this entry doesn’t match what is stored. Discard it and reload to try again.");
   if(next.journal?.status==="confirmed"){callback.current(next.journal.request);return true;}
  }
 }
 function remove(clear:(token:PhysicalSnapshot)=>PhysicalSnapshot){
  if(!accessCurrent()||busyRef.current||!snapshot.current)return false;
  try{const before=snapshot.current.journal,next=clear(snapshot.current);restore(next,operationStorage());setNotice(before?clearedNotice(before):"");callback.current();return true;}
  catch{setBlocked(true);setNotice("The entry is still saved; this device couldn’t remove it. Reload the page.");return false;}
 }
 const abandonRejected=()=>remove(token=>clearPhysicalSnapshot(operationStorage(),token));
 /** Service: stores that the entry is let go, before anything of it is removed. */
 function startClearing(why:ClearReason,lookedAt?:number){
  if(!accessCurrent()||busyRef.current||!snapshot.current)return false;
  try{const storage=operationStorage();restore(beginClearing(storage,snapshot.current,why,lookedAt),storage);setNotice("");return true;}catch{return false;}
 }
 /** Service: an entry whose last try has no usable time waits from now on. */
 function startWait(){
  if(!accessCurrent()||busyRef.current||!snapshot.current)return false;
  try{const storage=operationStorage();restore(startClearWait(storage,snapshot.current),storage);return true;}catch{return false;}
 }
 const finishClearing=()=>remove(token=>{const next=endClearing(operationStorage(),token);if(token.journal!.clearing==="recorded")recorded(noteConfirmed(operationStorage(),token.journal!.request));return next;});
 /** The bottle's history holds the entry: that settles it like the answer that never came. */
 function settleFound(receipt:unknown){
  const token=snapshot.current,storage=operationStorage();if(!accessCurrent()||busyRef.current||!token?.journal)return false;
  try{const {request}=token.journal,{effect,snapshot:next,note}=settleAnswer(storage,token,token,{kind:"confirmed",receipt});if(effect!=="confirmed"||note===null)return false;recorded(note);restore(next,storage);setNotice(FOUND_RECORDED);callback.current(request);return true;}catch{return false;}
 }
 function isRetainedCurrent(){try{if(!accessCurrent()||!snapshot.current)return false;assertPhysicalSnapshot(operationStorage(),snapshot.current);return true;}catch{return false;}}
 return {journal,refusal,snapshot:displayedSnapshot,notice:notice||(journal?.clearing?CLEARING_LEFT:journal?.rejected?REFUSED_AGAIN:""),blocked,busy,lastConfirmed,submit,adopt,abandonRejected,startClearing,startWait,finishClearing,settleFound,isRetainedCurrent,pending:journal!==null&&journal.status!=="confirmed"};
}

"use client";
import { FeatureAccessBoundary } from "../service/feature-access";
import { useWorkspaceAccess,useWorkspaceAllowed } from "../service/workspace-access";
import { DiscardWay } from "../service/ask-first";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { useCallback,useEffect,useRef,useState } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { SECTION_ROW_SURFACE, SectionRow } from "@/components/terroir-ui/section-row";
import { SelectField } from "@/components/terroir-ui/select-field";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import { posRequestSchema,posWineNames,type PosWorkspace } from "@/domains/pilot/pos/contract";
import { readPosRecovery,PosRecordDamaged,hasPosDoubt,posDoubtKey,settlePosDoubt,setAsidePosRecord,savePosDraft,beginPosOperation,clearPosOperation,advancePosOutcome,type PosRecovery } from "@/domains/pilot/pos/recovery";
import { posLocks,withPosTurn } from "@/domains/pilot/pos/recovery-lock";
import { PosDamagedRecord } from "./pos-damaged-record";
import { loadPos,PosRefused,PosTooLarge,SALES_REFUSED,submitPos } from "./pos-api";
import { actionablePosSales,matchingPosPours } from "@/domains/pilot/pos/exceptions";
import { PosExceptions } from "./pos-exceptions";
import { readableTime, refsFor, shortRef } from "../service/service-words";
import { CONFIRM_WORD_INPUT,confirmWord } from "@/lib/pilot/confirm-word";
import { checkSale,DIFFERENT_SALE,isSentSale,SALE_KIND_WORDS,savedVersions,withoutSent } from "./pos-sale-fields";
import { MAY_BE_SENT,PosSavedEdits,type UnsavedSale } from "./pos-saved-edits";
import { PosSaleForm,POS_INPUT as INPUT } from "./pos-sale-form";
import { PosEndDate,PosPeriodChoice } from "./pos-period";
import { POS_TOO_LARGE_MESSAGE } from "@/domains/pilot/pos/period";
import { PosTestFiles } from "./pos-test-files";
/** The access check passed, but the dates it read hold too many records to show. */
type TooLarge={tooLarge:true};
type PosAuthority=PosWorkspace|TooLarge;
const isTooLarge=(value:PosAuthority):value is TooLarge=>"tooLarge" in value;
/** Null when the server refused. */
const posGranted=(value:PosAuthority|null)=>!!value&&(isTooLarge(value)||value.permission);
export function PosPanel({actorUserId,scope}:{actorUserId:string;scope:CustodyScope}){
 const {actorId,tenantId,venueId}=scope;
 // An access check re-reads the dates on screen, so it never swaps an older period for the latest one.
 const scopeKey=`${actorUserId}:${actorId}:${tenantId}:${venueId}`;const until=useRef<{key:string;value:string|null}>({key:scopeKey,value:null});const onUntil=useCallback((value:string|null)=>{until.current={key:scopeKey,value};},[scopeKey]);
 const verify=useCallback((signal:AbortSignal):Promise<PosAuthority|null>=>loadPos(actorUserId,{actorId,tenantId,venueId},signal,until.current.key===scopeKey?until.current.value:null).catch(e=>{if(e instanceof PosTooLarge)return{tooLarge:true};if(e instanceof PosRefused)return null;throw e;}),[actorUserId,actorId,tenantId,venueId,scopeKey]);
 // An edit this device couldn't keep holds the page. Its way out sits outside the part a failed access check hides, and outside the stock check that can hide this whole screen.
 const[discard,setDiscard]=useState<(()=>void)|null>(null),onUnsaved=useCallback((next:(()=>void)|null)=>setDiscard(()=>next),[setDiscard]);
 const way=<DiscardWay discard={discard} ask="Discard the unsent sales edit" result="The unsent sales edit was discarded."><p>An edit to a sales record is still unsent and isn’t saved on this device. Discarding it changes nothing that was saved or sent.</p></DiscardWay>;
 return <FeatureAccessBoundary key={scopeKey} verify={verify} admitted={posGranted} deniedMessage={SALES_REFUSED} whenHidden={way}>{authority=><PosWorkspacePanel actorUserId={actorUserId} scope={scope} authority={authority??undefined} onUntil={onUntil} onUnsaved={onUnsaved}/>}</FeatureAccessBoundary>;
}
/** Drops the message once a read fits again, and keeps any other. */
const settledSize=(notice:string)=>notice===POS_TOO_LARGE_MESSAGE?"":notice;
type Period={until:string|null};
const LATEST:Period={until:null};
const SAME_SALE=`If it is the same sale, clear this and do not enter it again. Only use a new version for a later void, refund or correction. ${DIFFERENT_SALE}`;
type Kind="observe"|"link";
/** Sales with a request still on its way, also from before this panel was last put on the page. */
const running=new Set<string>();
const CONFIRM:Record<Kind,string>={observe:"RECORD",link:"LINK"};
/** What a person ticked and typed, for one action and the exact details that were on screen. */
type Confirmation={kind:Kind;basis:string;reviewed:boolean;word:string};
/** How the record kept on this device stands. `unsure` is set whenever it couldn't be read, since it may have held a send, and only a read of the latest sales beside a readable record clears it. */
type Kept={unsure:boolean}&({at:"readable"}|{/** Typed, and its turn to be saved hasn't come yet. */at:"saving";draft:PosRecovery["draft"]}|{at:"unsaved";sale:UnsavedSale;damaged:boolean}|{at:"unreadable";damaged:boolean;/** The person chose to leave although this device can’t save here. Nothing kept was touched. */released:boolean});
type KeptStep=Kept extends infer K?K extends Kept?Omit<K,"unsure">:never:never;
function PosWorkspacePanel({actorUserId,scope,authority,onUntil,onUnsaved}:{actorUserId:string;scope:CustodyScope;authority?:PosAuthority;onUntil:(value:string|null)=>void;onUnsaved:(discard:(()=>void)|null)=>void}){
 const accessCurrent=useWorkspaceAccess(),reachable=useWorkspaceAllowed();
 const[opened,setOpened]=useState(false);const[revision,setRevision]=useState(0);const[loaded,setLoaded]=useState<{revision:number;value:PosWorkspace}|null>(null);const[failed,setFailed]=useState<number|null>(null);const[period,setPeriod]=useState<Period>(LATEST);const[settled,setSettled]=useState<Period>(LATEST);const periodRef=useRef<Period>(LATEST);const shownUntil=useRef<string|null>(null);const putBack=useRef<{key:string;period:Period}|null>(null);const[state,setState]=useState<PosRecovery|null>(null);const stateRef=useRef<PosRecovery|null>(null);const[kept,setKeptState]=useState<Kept>({at:"readable",unsure:false});const keptRef=useRef<Kept>(kept);const[notice,setNotice]=useState("");const[busy,setBusy]=useState(false);const busyRef=useRef(false);const generation=useRef(0);const[confirmation,setConfirmation]=useState<Confirmation|null>(null);const[saves,setSaves]=useState(0);const keepNotice=useRef(false);/** What is on screen was let go of without access, so it is read again once access is back. */const rereadDue=useRef(false);
 /** Every change to how the record stands goes through here. */
 const setKept=useCallback((next:KeptStep,sure=false,doubt=false)=>{const unsure=doubt||next.at==="unreadable"||next.at==="unsaved"&&!!next.sale.unreadable||!sure&&keptRef.current.unsure;keptRef.current={...next,unsure} as Kept;setKeptState(keptRef.current);},[]);
 const unsaved=kept.at==="unsaved"?kept.sale:null,blocked=kept.at==="unreadable",released=kept.at==="unreadable"&&kept.released,unsure=kept.unsure;/** Turns asked for before the record left the screen do nothing. */const turns=useRef(0);
 // An access check brings its own fresh read of the same dates. Without one, the last read stays on screen as an old one.
 // Before opening, after a refusal, and whenever the kept record isn’t on screen, `state` is null: only this panel's own next read brings the sales in, with that record.
 const[seenAuthority,setSeenAuthority]=useState(authority);if(authority!==seenAuthority){setSeenAuthority(authority);if(!state){/* Nothing it says is shown. */}else if(authority&&isTooLarge(authority)){setLoaded(old=>old&&{...old,revision:-1});setFailed(revision);setNotice(POS_TOO_LARGE_MESSAGE);}else if(authority){/* It brings no read of the kept record, so while that is in doubt this panel's own read is still due. */setLoaded({revision:kept.unsure?-1:revision,value:authority});setNotice(settledSize);}}
 const key=`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}:${revision}`;
 // The last read of this venue stays on screen, locked, until the next one arrives, so nothing typed below is thrown away.
 const workspace=loaded?.value??null;const stale=!!loaded&&loaded.revision!==revision;const stuck=blocked||!!unsaved||unsure;
 /** The way out of an unreadable record is on this panel, so it holds nobody while an access check hides it. */
 const guarded=blocked&&!released&&reachable||!!unsaved||kept.at==="saving";const periodLoading=!!workspace&&settled!==period;
 const invalidate=useCallback(()=>{generation.current++;},[]);
 /** Without permission nothing kept may stay on screen, and no reply still on its way may be used. What this device keeps is left as it is, for when access is back. */
 const forget=useCallback(()=>{generation.current++;busyRef.current=false;setBusy(false);keepNotice.current=false;setNotice("");stateRef.current=null;setState(null);turns.current++;setKept({at:"readable"});setConfirmation(null);},[setKept]);
 /** The server refused, so the sales go too. The dates chosen are kept for another try. */
 const refuse=useCallback(()=>{forget();shownUntil.current=periodRef.current.until;setSettled(periodRef.current);setLoaded(null);setNotice(SALES_REFUSED);},[forget]);
 useEffect(()=>{const changed=(event:Event)=>{if(isPilotVisibilityCheck(event)){if(!stateRef.current||keptRef.current.unsure)setRevision(v=>v+1);generation.current++;setSettled(periodRef.current);shownUntil.current=periodRef.current.until;setConfirmation(null);busyRef.current=false;setBusy(false);return;}invalidate();setLoaded(null);setConfirmation(null);setRevision(v=>v+1);};window.addEventListener("terroir:session-changed",changed);return()=>window.removeEventListener("terroir:session-changed",changed);},[invalidate]);
 // Another tab set a damaged record aside, so what this one shows may miss a sale that was sent.
 useEffect(()=>{const doubted=(event:StorageEvent)=>{if(event.key!==posDoubtKey(actorUserId,scope)||event.newValue===null)return;setKept(keptRef.current,false,true);setRevision(v=>v+1);};window.addEventListener("storage",doubted);return()=>window.removeEventListener("storage",doubted);},[actorUserId,scope,setKept]);
 useEffect(()=>{const guard=(e:Event)=>{if(guarded)e.preventDefault();};window.addEventListener("terroir:workspace-navigation",guard);return()=>window.removeEventListener("terroir:workspace-navigation",guard);},[guarded]);
 useEffect(()=>{if(!guarded)return;const unload=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue="";};window.addEventListener("beforeunload",unload);return()=>window.removeEventListener("beforeunload",unload);},[guarded]);
 // A refresh elsewhere on the page ends the access a send started with, so its reply is never taken. The kept send stays unconfirmed and can be sent again.
 useEffect(()=>{if(!busyRef.current&&!rereadDue.current||!accessCurrent())return;rereadDue.current=false;generation.current++;busyRef.current=false;setBusy(false);setRevision(v=>v+1);},[accessCurrent]);
 /** Goes back to the dates still on screen, without waiting for the read that was on its way. */
 const giveUpRead=useCallback(()=>{const back={until:shownUntil.current};putBack.current={key,period:back};periodRef.current=back;onUntil(back.until);setPeriod(back);setSettled(back);setFailed(revision);},[key,revision,onUntil]);
 useEffect(()=>{if(!opened||putBack.current?.period===period&&putBack.current.key===key)return;const epoch=++generation.current;const controller=new AbortController();void Promise.resolve().then(()=>{if(epoch!==generation.current)return;if(keepNotice.current)keepNotice.current=false;else setNotice("");setConfirmation(null);setBusy(false);busyRef.current=false;return loadPos(actorUserId,scope,controller.signal,period.until);}).then(w=>{if(!w||controller.signal.aborted||w.permission&&epoch!==generation.current)return;shownUntil.current=period.until;onUntil(period.until);setSettled(period);setLoaded({revision,value:w});setNotice(settledSize);if(!w.permission){forget();return;}if(keptRef.current.at==="unsaved"||keptRef.current.at==="saving")return;try{const current=readPosRecovery(actorUserId,scope);stateRef.current=current;setState(current);const sure=period.until===null;if(sure)settlePosDoubt(actorUserId,scope);setKept({at:"readable"},sure,!sure&&hasPosDoubt(actorUserId,scope));}catch(e){stateRef.current=null;setState(null);setKept({at:"unreadable",damaged:e instanceof PosRecordDamaged,released:false});}}).catch(e=>{if(e instanceof PosRefused){if(!controller.signal.aborted)refuse();return;}if(epoch!==generation.current)return;giveUpRead();setNotice(e instanceof Error?e.message:"Sales records couldn’t be loaded.");});return()=>{controller.abort();invalidate();};},[opened,key,revision,period,actorUserId,scope,invalidate,forget,refuse,onUntil,giveUpRead,setKept]);
 // A failed choice goes back to the dates still on screen without reading them again, so a later save reloads those.
 // Each choice is a new object, so choosing the same dates again retries them.
 function choosePeriod(value:string|null){if(!accessCurrent()||busyRef.current)return;const next={until:value};periodRef.current=next;onUntil(value);setPeriod(next);}
 function restore(next:PosRecovery){stateRef.current=next;setState(next);setKept({at:"readable"});}
 function turn<T>(step:()=>T,done:(result:T|null)=>void){const mine=turns.current;withPosTurn<T|null>(actorUserId,scope,()=>mine===turns.current&&accessCurrent()?step():null,result=>{if(mine===turns.current)done(result);},()=>{if(mine===turns.current)done(null);});}
 function restoreFresh(){try{restore(readPosRecovery(actorUserId,scope));return true;}catch(e){setKept({at:"unreadable",damaged:e instanceof PosRecordDamaged,released:false});return false;}}
 /** A result another tab settled may have changed the lists, so they are read again, with what was just said kept. */
 function rereadIfSettled(before:PosRecovery|null){if(keptRef.current.unsure){readLatest();return;}const now=stateRef.current?.journal;if(!now||now.status==="uncertain"||before?.journal?.status===now.status&&before.journal.request.operationKey===now.request.operationKey)return;keepNotice.current=true;setRevision(v=>v+1);}
 /** Only the latest sales show whether a send this device lost was recorded, so nothing is entered before they are read. */
 function readLatest(){keepNotice.current=true;if(periodRef.current.until!==null){const latest={until:null};periodRef.current=latest;onUntil(null);setPeriod(latest);}setRevision(v=>v+1);}
 function hold(sale:UnsavedSale,damaged=false,doubt=false){setKept({at:"unsaved",sale,damaged},false,doubt);}
 /** A turn nothing else may be done beside. One that comes after the screen moved on, or the person left, does nothing. */
 function busyTurn<T>(step:()=>T,done:(result:T|null)=>void){const epoch=generation.current;busyRef.current=true;setBusy(true);turn<T|null>(()=>epoch===generation.current?step():null,result=>{if(epoch!==generation.current)return;busyRef.current=false;setBusy(false);done(result);});}
 /** The damaged record goes only once a copy is kept, and what is stored after that is read again whatever came of it. */
 function setAside(){if(!accessCurrent()||busyRef.current)return;if(!posLocks()){setNotice("This browser can’t safely replace the damaged sales record, so nothing was changed. Update the browser, or use another device.");return;}
  busyTurn(()=>setAsidePosRecord(actorUserId,scope),result=>{const readable=restoreFresh();setNotice(result==="set_aside"?"A copy of the damaged sales record is kept on this device. Check your sales records before you enter a sale again.":readable?"The sales record was already fixed in another tab, so nothing was changed here.":"This device couldn’t keep a copy of the damaged sales record, so it was left as it is.");if(readable)readLatest();});}
 /** For when an access check hides this panel: only what is on screen goes, and storage is neither read nor changed. It may hold another tab's work by now, so the next read brings that in. */
 const discard=useCallback(()=>{turns.current++;setKept({at:"readable"});setConfirmation(null);stateRef.current=null;setState(null);rereadDue.current=true;},[setKept]),held=!!unsaved;
 useEffect(()=>{onUnsaved(held?discard:null);return()=>onUnsaved(null);},[held,discard,onUnsaved]);
 /** Keeps the typed details on screen when they aren't saved: a retry saves those, not the older ones. */
 function keep(expected:PosRecovery,draft:PosRecovery["draft"]){setConfirmation(null);const waiting=keptRef.current.at==="saving";setKept({at:"saving",draft});if(!waiting)save(expected,draft);}
 /** One save at a time. What was typed meanwhile is saved next, over the version this one stored. */
 function save(expected:PosRecovery,draft:PosRecovery["draft"],before=stateRef.current){turn(()=>savePosDraft(expected,draft),saved=>{const latest=keptRef.current.at==="saving"?keptRef.current.draft:draft;if(saved?.status!=="saved"){hold({draft:latest,other:saved?.status==="changed"?saved.stored:null},false,saved?.status==="failed"&&!!saved.unreadable);return;}
  if(latest!==draft){stateRef.current=saved.value;setState(saved.value);save(saved.value,latest,before);return;}restore(saved.value);rereadIfSettled(before);});}
 function change(patch:Partial<PosRecovery["draft"]>){if(!accessCurrent())return;const current=stateRef.current;if(!current||stuck||stale||busyRef.current||current.journal?.status==="uncertain")return;const typed=keptRef.current;keep(current,{...(typed.at==="saving"?typed.draft:current.draft),...patch});}
 function keepMine(){const expected=unsaved?.other??stateRef.current;if(accessCurrent()&&unsaved&&expected)keep(expected,unsaved.draft);}
 /** Lets go of the unsaved change only once what is saved could be read. Without access nothing is read, but the change can still be dropped. */
 function takeSaved(){if(!unsaved)return;try{if(!accessCurrent())throw new Error("no_access");const stored=readPosRecovery(actorUserId,scope);setConfirmation(null);const before=stateRef.current;restore(stored);rereadIfSettled(before);}catch(e){hold({draft:unsaved.draft,other:null,unreadable:true},e instanceof PosRecordDamaged);}}
 function takeOther(){if(!unsaved?.other)return;try{if(!accessCurrent())throw new Error("no_access");const stored=readPosRecovery(actorUserId,scope);if(JSON.stringify(stored)!==JSON.stringify(unsaved.other)){hold({draft:unsaved.draft,other:stored});return;}setConfirmation(null);const before=stateRef.current;restore(stored);rereadIfSettled(before);}catch(e){hold({draft:unsaved.draft,other:null,unreadable:true},e instanceof PosRecordDamaged);}}
 /** Leaving ends what is still on its way: a later answer writes and shows nothing. A kept send stays not confirmed. */
 function leave(){invalidate();busyRef.current=false;setBusy(false);giveUpRead();setKept({at:"unreadable",damaged:kept.at!=="readable"&&kept.at!=="saving"&&kept.damaged,released:true});}
 /** Only what is on screen goes. Storage isn’t touched, so this needs no access, and what it keeps can be read again later. */
 function dropUnsaved(){if(!unsaved?.unreadable)return;turns.current++;setConfirmation(null);stateRef.current=null;setState(null);leave();}
 /** Whatever was confirmed is asked for again, because the details on screen may now be another tab's. */
 function refusedSend(current:PosRecovery,changed:string){setConfirmation(null);if(restoreFresh())setNotice(JSON.stringify(stateRef.current)===JSON.stringify(current)?"This device couldn’t save the sales record, so nothing was sent. Try again.":changed);rereadIfSettled(current);}
 function clear(){if(!accessCurrent()||!workspace?.permission||kept.at==="saving"||busyRef.current)return;const before=stateRef.current,expected=before?.journal;if(!expected)return;const{status,request:{command}}=expected;setConfirmation(null);busyTurn(()=>clearPosOperation(actorUserId,scope,expected,draft=>status==="confirmed"?withoutSent(draft,command,workspace?.observations??[]):draft),cleared=>{if(!cleared){if(restoreFresh()){setNotice(JSON.stringify(stateRef.current?.journal)===JSON.stringify(expected)?"This device couldn’t clear the saved result, so it is still here. Try again.":"The saved sales record changed in another tab. Check it before clearing.");rereadIfSettled(before);}return;}restore(cleared);});}
 const basis=JSON.stringify(state?.draft??null);
 const confirmed=(kind:Kind):Confirmation=>confirmation?.kind===kind&&confirmation.basis===basis?confirmation:{kind,basis,reviewed:false,word:""};
 const saleCheck=confirmed("observe"),matchCheck=confirmed("link");
 async function commit(kind:Kind){if(!accessCurrent())return;const current=stateRef.current;if(!current||!workspace?.permission||busyRef.current||stuck||keptRef.current.at!=="readable"||settled!==periodRef.current)return;
  // Taken before the turn, so a second press finds it busy. A turn that comes after the screen moved on starts nothing.
  const epoch=generation.current,start=(next:PosRecovery)=>new Promise<PosRecovery|null>(done=>{busyRef.current=true;setBusy(true);turn<PosRecovery|null>(()=>epoch===generation.current?beginPosOperation(next,current.journal):null,done);}),idle=()=>{busyRef.current=false;setBusy(false);};let journal=current.journal?.status==="uncertain"?current.journal:null;
  if(!journal){const given=confirmed(kind);if(stale||!given.reviewed||given.word!==CONFIRM[kind]||given.basis!==JSON.stringify(current.draft))return;const d=current.draft;let command:unknown;let label:string;
   if(kind==="observe"){const packageRow=workspace.packages.find(p=>p.packageId===d.packageId);const checked=checkSale(d,workspace.packages.map(p=>p.packageId),Date.now());if(!packageRow||checked.first){setNotice("The sale changed before it was sent. Check it and save again.");return;}const v=checked.values;command={version:1,kind:"observe",sourceSystem:"manual_pos",sourceEventId:v.sourceEventId,sourceRevision:v.sourceRevision,packageId:d.packageId,quantityMl:v.quantityMl,financialStatus:d.financialStatus,occurredAt:v.occurredAt,sourceRef:v.sourceRef,provenance:"manual"};label=`${packageRow.label} · ${SALE_KIND_WORDS[d.financialStatus]} · ${v.quantityMl} ml · till record ${v.sourceEventId} (version ${v.sourceRevision}) · ${v.sourceRef}`;
   }else{const observation=actionablePosSales(workspace).find(o=>o.id===d.observationId);const pours=matchingPosPours(workspace,d.observationId??"");const event=pours.find(e=>e.id===d.physicalEventId);if(!observation||!event){setNotice("Choose a sale that isn’t matched yet and the pour that matches it.");return;}command={version:1,kind:"link",observationId:observation.id,physicalEventId:event.id};label=`Till record ${observation.sourceEventId} (version ${observation.sourceRevision}) · ${observation.quantityMl} ml sale · pour ref ${refsFor(pours.map(e=>e.id))(event.id)} · ${event.quantityMl} ml poured`;}
   const p=posRequestSchema.safeParse({actorUserId,scope,operationKey:crypto.randomUUID(),command});if(!p.success){setNotice("This record can’t be sent. Check it and try again.");return;}journal={request:p.data,label,status:"uncertain"};const begun=await start({...current,journal});if(epoch!==generation.current)return;idle();if(!begun){refusedSend(current,"The sales details changed in another tab, so nothing was sent. Check what is shown now and confirm it again.");return;}restore(begun);journal=begun.journal;if(!journal||journal.status!=="uncertain")return;
  }
  else{if(running.has(journal.request.operationKey)){setNotice("This sales record was still being sent, so it wasn’t sent again. Try again in a moment. If this keeps happening, reload the page.");return;}const fresh=await start(current);if(epoch!==generation.current)return;idle();if(!fresh){refusedSend(current,"The saved sales record changed in another tab. Check it before sending again.");return;}restore(fresh);journal=fresh.journal;if(!journal||journal.status!=="uncertain")return;}
  busyRef.current=true;setBusy(true);setConfirmation(null);setNotice("");const operation=journal.request.operationKey;running.add(operation);const outcome=await submitPos(journal.request);running.delete(operation);if(outcome.status==="refused"){refuse();return;}if(!accessCurrent()||epoch!==generation.current)return;const{request}=journal;const advanced=await new Promise<PosRecovery|null>(done=>turn<PosRecovery|null>(()=>advancePosOutcome(request,outcome),done));
  if(accessCurrent()&&epoch===generation.current){busyRef.current=false;setBusy(false);if(!advanced){restoreFresh();const now=keptRef.current as Kept;setKept({at:"unreadable",damaged:now.at==="unreadable"&&now.damaged,released:false});setNotice("The reply couldn’t be saved on this device. Reload the page before continuing.");return;}stateRef.current=advanced;setState(advanced);if(advanced.journal?.status!=="uncertain")setRevision(v=>v+1);
   // A save closes both forms, so the next one starts from the lists that include it.
   if(advanced.journal?.status==="confirmed")setSaves(v=>v+1);}
 }
 if(!opened)return<SectionRow className={SECTION_ROW_SURFACE} label="Sales records" hint="Enter sales by hand and match them to pours. Stock never changes here." onClick={()=>setOpened(true)}/>;
 if(!workspace)return<section aria-live="polite" className="rounded-card border border-rule bg-surface p-md shadow-card">
<p>{notice||"Loading sales records…"}</p>{notice&&<PressButton onClick={()=>setRevision(v=>v+1)}>Try loading sales records again</PressButton>}{notice&&period.until&&<PressButton className="mt-sm" onClick={()=>choosePeriod(null)}>Show the latest sales</PressButton>}{notice&&<PosEndDate disabled={false} onChoose={choosePeriod}/>}</section>;
 const pending=state?.journal?.status==="uncertain";const draft=kept.at==="saving"?kept.draft:unsaved?.draft??state?.draft;const names=posWineNames(workspace);const refreshing=stale&&failed!==revision;const locked=busy||stuck||stale||pending||periodLoading||!workspace.permission;const saved=state?.journal?.status==="confirmed"&&state.journal.request.command.kind==="observe"?state.journal.request.command:null;const refused=state?.journal?.status==="rejected"&&state.journal.request.command.kind==="observe"?state.journal.request.command:null;const refusedCopy=refused?savedVersions(workspace.observations,refused.sourceEventId).find(o=>o.sourceRevision===refused.sourceRevision):undefined;const savedId=saved&&state&&isSentSale(state.draft,saved)?state.journal?.receipt?.observationId:undefined;const shown=workspace.period;const savedElsewhere=!!saved&&!!shown&&(Date.parse(saved.occurredAt)<Date.parse(shown.from)||!shown.latest&&Date.parse(saved.occurredAt)>=Date.parse(shown.to));const sales=actionablePosSales(workspace);const selectedSale=sales.some(o=>o.id===draft?.observationId);const refusedMatch=state?.journal?.status==="rejected"&&state.journal.request.command.kind==="link";const receipt=state?.journal?.receipt;const matches=selectedSale?matchingPosPours(workspace,draft?.observationId??""):[];const pourRef=refsFor(matches.map(e=>e.id));const selectedPour=matches.some(e=>e.id===draft?.physicalEventId);
 return<section className="space-y-md rounded-card border border-rule bg-surface p-md shadow-card">
<header>
<h3 className="font-serif text-subheading">Sales entered by hand</h3>
<p className="mt-xs text-control">Sales, voids and refunds are kept apart from counts and pours. They never change stock, and a void or refund never puts a bottle back.</p>
<p className="mt-xs text-control text-grey">No till system is connected and no prices are kept. Sending the same record again doesn’t save it twice. A new version is kept as another record.</p>
</header>
 {!workspace.permission&&<p role="status">{SALES_REFUSED}</p>}{refreshing&&<p role="status" className="text-control">Updating sales records…</p>}{notice&&<p role="alert">{notice}</p>}{workspace.permission&&unsure&&!blocked&&!unsaved&&<p role="status" className="text-control">{MAY_BE_SENT} You can enter sales again once the latest sales are loaded.</p>}{stale&&!refreshing&&<div className="space-y-xs text-control">{workspace.permission&&<p>The list below is from before the last change. Load it again before you enter or match another sale.</p>}<PressButton onClick={()=>setRevision(v=>v+1)}>Try loading sales records again</PressButton></div>}{notice===POS_TOO_LARGE_MESSAGE&&<PosEndDate disabled={busy||periodLoading} onChoose={choosePeriod}/>}{workspace.permission&&unsaved&&<PosSavedEdits unsaved={unsaved} names={names} onRetry={keepMine} onUseSaved={takeSaved} onKeepMine={keepMine} onUseOther={takeOther} onDrop={dropUnsaved}/>}{workspace.permission&&blocked&&<div role="alert">
<p>This device can’t save your sales edits, so nothing can be sent.</p>
<p className="mt-xs text-control">{MAY_BE_SENT}</p>
{kept.at==="unreadable"&&kept.damaged&&<PosDamagedRecord onSetAside={setAside}/>}
<PressButton onClick={()=>{if(accessCurrent()&&restoreFresh()){setNotice("");rereadIfSettled(null);}}}>Try saving sales edits again</PressButton>
{released?<p role="status" className="mt-xs">Sales edits no longer keep you on this page. Whatever this device kept is still there.</p>:!unsaved&&<><p className="mt-xs text-control">Leaving doesn’t change or delete what this device kept.</p><PressButton tone="secondary" className="mt-xs" onClick={leave}>Leave without sales edits</PressButton></>}
</div>}
 {workspace.permission&&state?.journal&&<div aria-live="polite" className="break-words rounded-card border border-rule p-sm">
<h4 className="font-serif text-subheading">{pending?"Sales record not confirmed yet":state.journal.status==="confirmed"?"Sales record saved":"Sales record refused"}</h4>
<p className="mt-xs text-control">{state.journal.label}</p>{state.journal.request.command.kind==="observe"&&<p className="mt-xs text-control">Time of the sale: {readableTime(state.journal.request.command.occurredAt)}</p>}
<p className="mt-xs text-control">Reference {shortRef(state.journal.request.operationKey)} · stock not changed</p>{receipt&&<p className="mt-xs text-control">Saved as {shortRef(receipt.action==="link"?receipt.linkId:receipt.observationId)}{receipt.replayed?" · already saved before":""}</p>}{savedElsewhere&&<p className="mt-xs text-control">This sale is from other dates than the ones shown below. Choose those dates to see it.</p>}{refusedMatch&&<p className="mt-xs text-control">The sale or the pour may have changed since you chose it: one may be matched now, the pour may be undone or given away, or the sale may have another version. Clear this and choose again from the lists below.</p>}{refused&&(refusedCopy?<p className="mt-xs text-control">This till record is already saved: {names.get(refusedCopy.packageId)??"a wine no longer on the list"} · {SALE_KIND_WORDS[refusedCopy.financialStatus]} · {refusedCopy.quantityMl} ml · {readableTime(refusedCopy.occurredAt)} · version {refusedCopy.sourceRevision}. {SAME_SALE}</p>:<p className="mt-xs text-control">This till record may already be saved, perhaps on dates not shown below. {SAME_SALE} If it was never saved, check that the wine is still on the list.</p>)}{pending&&<PressButton className="mt-sm" disabled={busy||stuck||periodLoading||!workspace.permission} onClick={()=>void commit(state.journal!.request.command.kind)}>Check and send the sales record again</PressButton>}{state.journal.status==="rejected"&&<PressButton className="mt-sm" disabled={busy||stuck} onClick={clear}>Clear the refused sales record</PressButton>}{state.journal.status==="confirmed"&&<PressButton className="mt-sm" disabled={busy||stuck} onClick={clear}>Enter another sales record</PressButton>}</div>}
 {workspace.permission&&state&&draft&&<ActionIsland key={`sale:${saves}`} label="Enter a sale by hand" title="Record a sale, void or refund. Stock doesn’t change." dirty={guarded} blockedMessage="Save or clear the sales edits before closing this.">
<PosSaleForm key={state.journal?.request.operationKey??"new"} draft={draft} packages={workspace.packages} names={names} observations={savedId?workspace.observations.filter(o=>o.id!==savedId):workspace.observations} locked={locked} reviewed={saleCheck.reviewed} word={saleCheck.word} onChange={change} onReviewed={reviewed=>setConfirmation({...saleCheck,reviewed})} onWord={word=>setConfirmation({...saleCheck,word})} onSave={()=>void commit("observe")}/>
</ActionIsland>}
 {workspace.permission&&<PosTestFiles key={`tests:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={actorUserId} scope={scope} enabled={workspace.testFiles===true} priorRevisions={workspace.observations} onConfirmed={()=>setRevision(v=>v+1)}/>}
 {workspace.permission&&shown&&<PosPeriodChoice period={shown} loading={periodLoading} disabled={busy} onChoose={choosePeriod}/>}
 {workspace.permission&&<PosExceptions key={`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} workspace={workspace}/>}
 {workspace.permission&&draft&&<ActionIsland key={`match:${saves}`} label="Match a sale to a pour" title="Match one sale to a pour already recorded" dirty={guarded} blockedMessage="Save or clear the sales edits before closing this.">
<div className="space-y-sm">
<p className="text-control">Only a sale and a pour that aren’t matched yet, aren’t undone, and have the same wine and ml can be matched. Matching doesn’t add a pour or change a count.</p>
<label className="block text-control">Sale not matched yet<SelectField aria-label="Sale not matched yet" className={INPUT} value={draft.observationId??""} disabled={locked} onChange={e=>change({observationId:e.target.value||null,physicalEventId:null})}>
<option value="">Choose a sale</option>{draft.observationId&&!selectedSale&&<option value={draft.observationId}>Saved choice needs checking · ref {shortRef(draft.observationId)}</option>}{sales.map(o=>
<option key={o.id} value={o.id}>Till record {o.sourceEventId} (version {o.sourceRevision}) · {o.quantityMl} ml · {readableTime(o.occurredAt)}</option>)}</SelectField>
</label>
{draft.observationId&&!selectedSale&&<p role="status" className="text-control">The saved sale can’t be matched now: it may already be matched, have more than one version, or be from other dates than the ones shown. Your choice is kept until you change it.</p>}
<label className="block text-control">Pour that matches<SelectField aria-label="Pour that matches" className={INPUT} value={draft.physicalEventId??""} disabled={locked} onChange={e=>change({physicalEventId:e.target.value||null})}>
<option value="">Choose a pour</option>{draft.physicalEventId&&!selectedPour&&<option value={draft.physicalEventId}>Saved choice needs checking · ref {shortRef(draft.physicalEventId)}</option>}{matches.map(e=>
<option key={e.id} value={e.id}>{e.quantityMl} ml · {readableTime(e.occurredAt)} · ref {pourRef(e.id)}</option>)}</SelectField>
</label>{draft.physicalEventId&&!selectedPour&&<p role="status" className="text-control">The saved pour can’t be matched now: it may already be matched, undone, a different wine or ml, or from other dates than the ones shown. Your choice is kept until you change it.</p>}{selectedSale&&!matches.length&&<p className="text-control text-grey">No unmatched pour on the dates shown has the same wine and ml as this sale.</p>}<label className="flex min-h-11 items-start gap-sm text-control">
<input type="checkbox" className="mt-xs size-5 shrink-0" checked={matchCheck.reviewed} disabled={locked} onChange={e=>setConfirmation({...matchCheck,reviewed:e.target.checked})}/>
<span>I checked this sale and this pour. Matching them doesn’t change stock.</span>
</label>
<label className="block text-control">Type LINK to confirm<input aria-label="Type LINK to confirm" {...CONFIRM_WORD_INPUT} className={INPUT} maxLength={4} value={matchCheck.word} disabled={locked} onChange={e=>setConfirmation({...matchCheck,word:confirmWord(e.target.value)})}/>
</label>
<PressButton disabled={locked||!selectedSale||!selectedPour||!matchCheck.reviewed||matchCheck.word!=="LINK"} onClick={()=>void commit("link")}>Match sale to pour</PressButton>
</div>
</ActionIsland>}
 </section>;
}

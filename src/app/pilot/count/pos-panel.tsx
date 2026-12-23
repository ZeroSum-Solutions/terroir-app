"use client";
import { FeatureAccessBoundary } from "../service/feature-access";
import { useWorkspaceAccess } from "../service/workspace-access";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { useCallback,useEffect,useRef,useState,useLayoutEffect } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { SECTION_ROW_SURFACE, SectionRow } from "@/components/terroir-ui/section-row";
import { SelectField } from "@/components/terroir-ui/select-field";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import { posRequestSchema,type PosWorkspace } from "@/domains/pilot/pos/contract";
import { readPosRecovery,savePosRecovery,beginPosOperation,clearPosOperation,advancePosOutcome,type PosRecovery } from "@/domains/pilot/pos/recovery";
import { loadPos,submitPos } from "./pos-api";
import { actionablePosSales,matchingPosPours } from "@/domains/pilot/pos/exceptions";
import { PosExceptions } from "./pos-exceptions";
import { readableTime, refsFor, shortRef } from "../service/service-words";
import { CONFIRM_WORD_INPUT,confirmWord } from "@/lib/pilot/confirm-word";
import { checkSale,DIFFERENT_SALE,isSentSale,SALE_KIND_WORDS,savedVersions } from "./pos-sale-fields";
import { PosSaleForm,POS_INPUT as INPUT } from "./pos-sale-form";
import { ListPrices } from "../list/list-prices";
import { PosPeriodChoice } from "./pos-period";
import { PosTestFiles } from "./pos-test-files";
const posGranted=(value:PosWorkspace)=>value.permission;
export function PosPanel({actorUserId,scope}:{actorUserId:string;scope:CustodyScope}){
 const {actorId,tenantId,venueId}=scope;
 // An access check re-reads the dates on screen, so it never swaps an older period for the latest one.
 const scopeKey=`${actorUserId}:${actorId}:${tenantId}:${venueId}`;const until=useRef<{key:string;value:string|null}>({key:scopeKey,value:null});const onUntil=useCallback((value:string|null)=>{until.current={key:scopeKey,value};},[scopeKey]);
 const verify=useCallback((signal:AbortSignal)=>loadPos(actorUserId,{actorId,tenantId,venueId},signal,until.current.key===scopeKey?until.current.value:null),[actorUserId,actorId,tenantId,venueId,scopeKey]);
 return <FeatureAccessBoundary key={scopeKey} verify={verify} admitted={posGranted} deniedMessage="You no longer have access to sales records here. Nothing was read.">{authority=><PosWorkspacePanel actorUserId={actorUserId} scope={scope} authority={authority} onUntil={onUntil}/>}</FeatureAccessBoundary>;
}
type Period={until:string|null};
const LATEST:Period={until:null};
const SAME_SALE=`If it is the same sale, clear this and do not enter it again. Only use a new version for a later void, refund or correction. ${DIFFERENT_SALE}`;
function PosWorkspacePanel({actorUserId,scope,authority,onUntil}:{actorUserId:string;scope:CustodyScope;authority?:PosWorkspace;onUntil:(value:string|null)=>void}){
 const accessCurrent=useWorkspaceAccess();
 const[opened,setOpened]=useState(false);const[revision,setRevision]=useState(0);const[loaded,setLoaded]=useState<{key:string;value:PosWorkspace;authority?:PosWorkspace}|null>(null);const[period,setPeriod]=useState<Period>(LATEST);const[settled,setSettled]=useState<Period>(LATEST);const periodRef=useRef<Period>(LATEST);const shownUntil=useRef<string|null>(null);const putBack=useRef<{key:string;period:Period}|null>(null);const[state,setState]=useState<PosRecovery|null>(null);const stateRef=useRef<PosRecovery|null>(null);const[blocked,setBlocked]=useState(false);const[notice,setNotice]=useState("");const[busy,setBusy]=useState(false);const busyRef=useRef(false);const generation=useRef(0);const[reviewed,setReviewed]=useState(false);const[word,setWord]=useState("");
 const authorityRef=useRef(authority);useLayoutEffect(()=>{authorityRef.current=authority;},[authority]);
 const key=`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}:${revision}`;const workspace=authority&&loaded?.authority!==authority?authority:loaded?.key===key?loaded.value:null;const periodLoading=!!workspace&&settled!==period;
 const invalidate=useCallback(()=>{generation.current++;},[]);
 useEffect(()=>{const changed=(event:Event)=>{if(isPilotVisibilityCheck(event)){if(!stateRef.current)setRevision(v=>v+1);generation.current++;setSettled(periodRef.current);shownUntil.current=periodRef.current.until;setReviewed(false);setWord("");busyRef.current=false;setBusy(false);return;}invalidate();setLoaded(null);setReviewed(false);setWord("");setRevision(v=>v+1);};window.addEventListener("terroir:session-changed",changed);return()=>window.removeEventListener("terroir:session-changed",changed);},[invalidate]);
 useEffect(()=>{const guard=(e:Event)=>{if(blocked)e.preventDefault();};window.addEventListener("terroir:workspace-navigation",guard);return()=>window.removeEventListener("terroir:workspace-navigation",guard);},[blocked]);
 useEffect(()=>{if(!opened||putBack.current?.period===period&&putBack.current.key===key)return;const epoch=++generation.current;const controller=new AbortController();void Promise.resolve().then(()=>{if(epoch!==generation.current)return;setNotice("");setReviewed(false);setWord("");setBusy(false);busyRef.current=false;return loadPos(actorUserId,scope,controller.signal,period.until);}).then(w=>{if(!w||epoch!==generation.current)return;shownUntil.current=period.until;onUntil(period.until);setSettled(period);setLoaded({key,value:w,authority:authorityRef.current});try{const current=readPosRecovery(actorUserId,scope);stateRef.current=current;setState(current);setBlocked(false);}catch{stateRef.current=null;setState(null);setBlocked(true);}}).catch(e=>{if(epoch!==generation.current)return;const back={until:shownUntil.current};putBack.current={key,period:back};periodRef.current=back;onUntil(back.until);setPeriod(back);setSettled(back);setNotice(e instanceof Error?e.message:"Sales records couldn’t be loaded.");});return()=>{controller.abort();invalidate();};},[opened,key,period,actorUserId,scope,invalidate,onUntil]);
 // A failed choice goes back to the dates still on screen without reading them again, so a later save reloads those.
 // Each choice is a new object, so choosing the same dates again retries them.
 function choosePeriod(value:string|null){if(!accessCurrent()||busyRef.current)return;const next={until:value};periodRef.current=next;onUntil(value);setPeriod(next);}
 function restore(next:PosRecovery){stateRef.current=next;setState(next);setBlocked(false);}
 function restoreFresh(){try{restore(readPosRecovery(actorUserId,scope));return true;}catch{setBlocked(true);return false;}}
 function persist(next:PosRecovery){if(!accessCurrent())return false;if(!savePosRecovery(next)){restoreFresh();setBlocked(true);setNotice("This device couldn’t save the sales edits. Reload the page before sending or leaving.");return false;}return restoreFresh();}
 function clear(resetDraft:boolean){if(!accessCurrent())return;const expected=stateRef.current?.journal;if(!expected)return;const cleared=clearPosOperation(actorUserId,scope,expected,resetDraft);if(!cleared){restoreFresh();setNotice("The saved sales record changed in another tab. Check it before clearing.");return;}restore(cleared);setReviewed(false);setWord("");}
 function change(patch:Partial<PosRecovery["draft"]>){if(!accessCurrent())return;const current=stateRef.current;if(!current||blocked||busyRef.current||current.journal?.status==="uncertain")return;if(persist({...current,draft:{...current.draft,...patch}})){setReviewed(false);setWord("");}}
 async function commit(kind:"observe"|"link"){if(!accessCurrent())return;const current=stateRef.current;if(!current||!workspace?.permission||busyRef.current||blocked)return;let journal=current.journal?.status==="uncertain"?current.journal:null;
  if(!journal){if(!reviewed||word!==(kind==="observe"?"RECORD":"LINK"))return;const d=current.draft;let command:unknown;let label:string;
   if(kind==="observe"){const packageRow=workspace.packages.find(p=>p.packageId===d.packageId);const checked=checkSale(d,workspace.packages.map(p=>p.packageId),Date.now());if(!packageRow||checked.first){setNotice("The sale changed before it was sent. Check it and save again.");return;}const v=checked.values;command={version:1,kind:"observe",sourceSystem:"manual_pos",sourceEventId:v.sourceEventId,sourceRevision:v.sourceRevision,packageId:d.packageId,quantityMl:v.quantityMl,financialStatus:d.financialStatus,occurredAt:v.occurredAt,sourceRef:v.sourceRef,provenance:"manual"};label=`${packageRow.label} · ${SALE_KIND_WORDS[d.financialStatus]} · ${v.quantityMl} ml · till record ${v.sourceEventId} (version ${v.sourceRevision}) · ${v.sourceRef}`;
   }else{const observation=actionablePosSales(workspace).find(o=>o.id===d.observationId);const pours=matchingPosPours(workspace,d.observationId??"");const event=pours.find(e=>e.id===d.physicalEventId);if(!observation||!event){setNotice("Choose a sale that isn’t matched yet and the pour that matches it.");return;}command={version:1,kind:"link",observationId:observation.id,physicalEventId:event.id};label=`Till record ${observation.sourceEventId} (version ${observation.sourceRevision}) · ${observation.quantityMl} ml sale · pour ref ${refsFor(pours.map(e=>e.id))(event.id)} · ${event.quantityMl} ml poured`;}
   const p=posRequestSchema.safeParse({actorUserId,scope,operationKey:crypto.randomUUID(),command});if(!p.success){setNotice("This record can’t be sent. Check it and try again.");return;}journal={request:p.data,label,status:"uncertain"};const begun=beginPosOperation({...current,journal},current.journal);if(!begun){restoreFresh();setNotice("The saved sales record changed in another tab. Check it before entering another.");return;}restore(begun);journal=begun.journal;if(!journal||journal.status!=="uncertain")return;
  }
  else{const fresh=beginPosOperation(current,current.journal);if(!fresh){restoreFresh();setNotice("The saved sales record changed in another tab. Check it before sending again.");return;}restore(fresh);journal=fresh.journal;if(!journal||journal.status!=="uncertain")return;}
  const epoch=generation.current;busyRef.current=true;setBusy(true);setReviewed(false);setWord("");setNotice("");const outcome=await submitPos(journal.request);if(!accessCurrent()||epoch!==generation.current)return;const advanced=advancePosOutcome(journal.request,outcome);
  if(accessCurrent()&&epoch===generation.current){busyRef.current=false;setBusy(false);if(!advanced){restoreFresh();setBlocked(true);setNotice("The reply couldn’t be saved on this device. Reload the page before continuing.");return;}stateRef.current=advanced;setState(advanced);if(advanced.journal?.status==="confirmed")setRevision(v=>v+1);}
 }
 if(!opened)return<SectionRow className={SECTION_ROW_SURFACE} label="Sales records" hint="Enter sales by hand and match them to pours. Stock never changes here." onClick={()=>setOpened(true)}/>;
 if(!workspace)return<section aria-live="polite" className="rounded-card border border-rule bg-surface p-md shadow-card">
<p>{notice||"Loading sales records…"}</p>{notice&&<PressButton onClick={()=>setRevision(v=>v+1)}>Try loading sales records again</PressButton>}{notice&&period.until&&<PressButton className="mt-sm" onClick={()=>choosePeriod(null)}>Show the latest sales</PressButton>}</section>;
 const pending=state?.journal?.status==="uncertain";const locked=busy||blocked||pending||periodLoading||!workspace.permission;const saved=state?.journal?.status==="confirmed"&&state.journal.request.command.kind==="observe"?state.journal.request.command:null;const refused=state?.journal?.status==="rejected"&&state.journal.request.command.kind==="observe"?state.journal.request.command:null;const refusedCopy=refused?savedVersions(workspace.observations,refused.sourceEventId).find(o=>o.sourceRevision===refused.sourceRevision):undefined;const savedId=saved&&state&&isSentSale(state.draft,saved)?state.journal?.receipt?.observationId:undefined;const shown=workspace.period;const savedElsewhere=!!saved&&!!shown&&(Date.parse(saved.occurredAt)<Date.parse(shown.from)||!shown.latest&&Date.parse(saved.occurredAt)>=Date.parse(shown.to));const sales=actionablePosSales(workspace);const selectedSale=sales.some(o=>o.id===state?.draft.observationId);const matches=selectedSale?matchingPosPours(workspace,state?.draft.observationId??""):[];const pourRef=refsFor(matches.map(e=>e.id));const selectedPour=matches.some(e=>e.id===state?.draft.physicalEventId);
 return<section className="space-y-md rounded-card border border-rule bg-surface p-md shadow-card">
<header>
<h3 className="font-serif text-subheading">Sales entered by hand</h3>
<p className="mt-xs text-control">Sales, voids and refunds are kept apart from counts and pours. They never change stock, and a void or refund never puts a bottle back.</p>
<p className="mt-xs text-control text-grey">No till system is connected, and a sale is saved without its price. Sending the same record again doesn’t save it twice. A new version is kept as another record.</p>
</header>
 {!workspace.permission&&<p role="status">You don’t have access to sales records here. Nothing was read.</p>}{notice&&<p role="alert">{notice}</p>}{blocked&&<div role="alert">
<p>This device can’t save your sales edits, so nothing can be sent.</p>
<PressButton onClick={()=>{try{const current=readPosRecovery(actorUserId,scope);if(persist(current))setNotice("");}catch{setBlocked(true);}}}>Try saving sales edits again</PressButton>
</div>}
 {state?.journal&&<div aria-live="polite" className="break-words rounded-card border border-rule p-sm">
<h4 className="font-serif text-subheading">{pending?"Sales record not confirmed yet":state.journal.status==="confirmed"?"Sales record saved":"Sales record refused"}</h4>
<p className="mt-xs text-control">{state.journal.label}</p>
<p className="mt-xs text-control">Reference {shortRef(state.journal.request.operationKey)} · stock not changed</p>{state.journal.receipt&&<p className="mt-xs text-control">Saved as {shortRef(state.journal.receipt.observationId)}{state.journal.receipt.replayed?" · already saved before":""}</p>}{savedElsewhere&&<p className="mt-xs text-control">This sale is from other dates than the ones shown below. Choose those dates to see it.</p>}{refused&&(refusedCopy?<p className="mt-xs text-control">This till record is already saved: {workspace.packages.find(p=>p.packageId===refusedCopy.packageId)?.label??"a wine no longer on the list"} · {SALE_KIND_WORDS[refusedCopy.financialStatus]} · {refusedCopy.quantityMl} ml · {readableTime(refusedCopy.occurredAt)} · version {refusedCopy.sourceRevision}. {SAME_SALE}</p>:<p className="mt-xs text-control">This till record may already be saved, perhaps on dates not shown below. {SAME_SALE} If it was never saved, check that the wine is still on the list.</p>)}{pending&&<PressButton className="mt-sm" disabled={busy||blocked||!workspace.permission} onClick={()=>void commit(state.journal!.request.command.kind)}>Check and send the sales record again</PressButton>}{state.journal.status==="rejected"&&<PressButton className="mt-sm" disabled={busy||blocked} onClick={()=>clear(false)}>Clear the refused sales record</PressButton>}{state.journal.status==="confirmed"&&<PressButton className="mt-sm" disabled={busy||blocked} onClick={()=>clear(true)}>Enter another sales record</PressButton>}</div>}
 {workspace.permission&&state&&<ActionIsland label="Enter a sale by hand" title="Record a sale, void or refund. Stock doesn’t change." dirty={blocked} blockedMessage="Save or clear the sales edits before closing this.">
<PosSaleForm key={state.journal?.request.operationKey??"new"} draft={state.draft} packages={workspace.packages} observations={savedId?workspace.observations.filter(o=>o.id!==savedId):workspace.observations} locked={locked} reviewed={reviewed} word={word} price={state.draft.packageId?<ListPrices actorUserId={actorUserId} scope={scope} packageId={state.draft.packageId}/>:null} onChange={change} onReviewed={setReviewed} onWord={setWord} onSave={()=>void commit("observe")}/>
</ActionIsland>}
 {workspace.permission&&<PosTestFiles key={`tests:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={actorUserId} scope={scope} enabled={workspace.testFiles===true} priorRevisions={workspace.observations} onConfirmed={()=>setRevision(v=>v+1)}/>}
 {workspace.permission&&shown&&<PosPeriodChoice period={shown} loading={periodLoading} disabled={busy} onChoose={choosePeriod}/>}
 {workspace.permission&&<PosExceptions key={`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} workspace={workspace}/>}
 {workspace.permission&&state&&<ActionIsland label="Match a sale to a pour" title="Match one sale to a pour already recorded" dirty={blocked} blockedMessage="Save or clear the sales edits before closing this.">
<div className="space-y-sm">
<p className="text-control">Only a sale and a pour that aren’t matched yet, aren’t undone, and have the same wine and ml can be matched. Matching doesn’t add a pour or change a count.</p>
<label className="block text-control">Sale not matched yet<SelectField aria-label="Sale not matched yet" className={INPUT} value={state.draft.observationId??""} disabled={locked} onChange={e=>change({observationId:e.target.value||null,physicalEventId:null})}>
<option value="">Choose a sale</option>{state.draft.observationId&&!selectedSale&&<option value={state.draft.observationId}>Saved choice needs checking · ref {shortRef(state.draft.observationId)}</option>}{sales.map(o=>
<option key={o.id} value={o.id}>Till record {o.sourceEventId} (version {o.sourceRevision}) · {o.quantityMl} ml · {readableTime(o.occurredAt)}</option>)}</SelectField>
</label>
{state.draft.observationId&&!selectedSale&&<p role="status" className="text-control">The saved sale can’t be matched now: it may already be matched, have more than one version, or be from other dates than the ones shown. Your choice is kept until you change it.</p>}
<label className="block text-control">Pour that matches<SelectField aria-label="Pour that matches" className={INPUT} value={state.draft.physicalEventId??""} disabled={locked} onChange={e=>change({physicalEventId:e.target.value||null})}>
<option value="">Choose a pour</option>{state.draft.physicalEventId&&!selectedPour&&<option value={state.draft.physicalEventId}>Saved choice needs checking · ref {shortRef(state.draft.physicalEventId)}</option>}{matches.map(e=>
<option key={e.id} value={e.id}>{e.quantityMl} ml · {readableTime(e.occurredAt)} · ref {pourRef(e.id)}</option>)}</SelectField>
</label>{state.draft.physicalEventId&&!selectedPour&&<p role="status" className="text-control">The saved pour can’t be matched now: it may already be matched, undone, a different wine or ml, or from other dates than the ones shown. Your choice is kept until you change it.</p>}{!matches.length&&<p className="text-control text-grey">No unmatched pour on the dates shown has the same wine and ml as this sale.</p>}<label className="flex min-h-11 items-start gap-sm text-control">
<input type="checkbox" className="mt-xs size-5 shrink-0" checked={reviewed} disabled={locked} onChange={e=>setReviewed(e.target.checked)}/>
<span>I checked this sale and this pour. Matching them doesn’t change stock.</span>
</label>
<label className="block text-control">Type LINK to confirm<input aria-label="Type LINK to confirm" {...CONFIRM_WORD_INPUT} className={INPUT} maxLength={4} value={word} disabled={locked} onChange={e=>setWord(confirmWord(e.target.value))}/>
</label>
<PressButton disabled={locked||!selectedSale||!selectedPour||!reviewed||word!=="LINK"} onClick={()=>void commit("link")}>Match sale to pour</PressButton>
</div>
</ActionIsland>}
 </section>;
}

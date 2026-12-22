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
import { PosImportPanel } from "./pos-import-panel";
import { PosMappingPanel } from "./pos-mapping-panel";
import { PosMappingImportPanel } from "./pos-mapping-import-panel";
const INPUT="mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm py-xs text-base focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
const posGranted=(value:PosWorkspace)=>value.permission;
export function PosPanel({actorUserId,scope}:{actorUserId:string;scope:CustodyScope}){
 const {actorId,tenantId,venueId}=scope;
 const verify=useCallback((signal:AbortSignal)=>loadPos(actorUserId,{actorId,tenantId,venueId},signal),[actorUserId,actorId,tenantId,venueId]);
 return <FeatureAccessBoundary key={`${actorUserId}:${actorId}:${tenantId}:${venueId}`} verify={verify} admitted={posGranted} deniedMessage="You no longer have access to sales records here. Nothing was read.">{authority=><PosWorkspacePanel actorUserId={actorUserId} scope={scope} authority={authority}/>}</FeatureAccessBoundary>;
}
function PosWorkspacePanel({actorUserId,scope,authority}:{actorUserId:string;scope:CustodyScope;authority?:PosWorkspace}){
 const accessCurrent=useWorkspaceAccess();
 const[opened,setOpened]=useState(false);const[revision,setRevision]=useState(0);const[loaded,setLoaded]=useState<{key:string;value:PosWorkspace;authority?:PosWorkspace}|null>(null);const[state,setState]=useState<PosRecovery|null>(null);const stateRef=useRef<PosRecovery|null>(null);const[blocked,setBlocked]=useState(false);const[notice,setNotice]=useState("");const[busy,setBusy]=useState(false);const busyRef=useRef(false);const generation=useRef(0);const[reviewed,setReviewed]=useState(false);const[word,setWord]=useState("");
 const authorityRef=useRef(authority);useLayoutEffect(()=>{authorityRef.current=authority;},[authority]);
 const key=`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}:${revision}`;const workspace=authority&&loaded?.authority!==authority?authority:loaded?.key===key?loaded.value:null;
 const invalidate=useCallback(()=>{generation.current++;},[]);
 useEffect(()=>{const changed=(event:Event)=>{if(isPilotVisibilityCheck(event)){if(!stateRef.current)setRevision(v=>v+1);generation.current++;setReviewed(false);setWord("");busyRef.current=false;setBusy(false);return;}invalidate();setLoaded(null);setReviewed(false);setWord("");setRevision(v=>v+1);};window.addEventListener("terroir:session-changed",changed);return()=>window.removeEventListener("terroir:session-changed",changed);},[invalidate]);
 useEffect(()=>{const guard=(e:Event)=>{if(blocked)e.preventDefault();};window.addEventListener("terroir:workspace-navigation",guard);return()=>window.removeEventListener("terroir:workspace-navigation",guard);},[blocked]);
 useEffect(()=>{if(!opened)return;const epoch=++generation.current;const controller=new AbortController();void Promise.resolve().then(()=>{if(epoch!==generation.current)return;setNotice("");setReviewed(false);setWord("");setBusy(false);busyRef.current=false;return loadPos(actorUserId,scope,controller.signal);}).then(w=>{if(!w||epoch!==generation.current)return;setLoaded({key,value:w,authority:authorityRef.current});try{const current=readPosRecovery(actorUserId,scope);stateRef.current=current;setState(current);setBlocked(false);}catch{stateRef.current=null;setState(null);setBlocked(true);}}).catch(e=>{if(epoch===generation.current)setNotice(e instanceof Error?e.message:"Sales records couldn’t be loaded.");});return()=>{controller.abort();invalidate();};},[opened,key,actorUserId,scope,invalidate]);
 function restore(next:PosRecovery){stateRef.current=next;setState(next);setBlocked(false);}
 function restoreFresh(){try{restore(readPosRecovery(actorUserId,scope));return true;}catch{setBlocked(true);return false;}}
 function persist(next:PosRecovery){if(!accessCurrent())return false;if(!savePosRecovery(next)){restoreFresh();setBlocked(true);setNotice("This device couldn’t save the sales edits. Reload the page before sending or leaving.");return false;}return restoreFresh();}
 function clear(resetDraft:boolean){if(!accessCurrent())return;const expected=stateRef.current?.journal;if(!expected)return;const cleared=clearPosOperation(actorUserId,scope,expected,resetDraft);if(!cleared){restoreFresh();setNotice("The saved sales record changed in another tab. Check it before clearing.");return;}restore(cleared);setReviewed(false);setWord("");}
 function change(patch:Partial<PosRecovery["draft"]>){if(!accessCurrent())return;const current=stateRef.current;if(!current||blocked||busyRef.current||current.journal?.status==="uncertain")return;if(persist({...current,draft:{...current.draft,...patch}})){setReviewed(false);setWord("");}}
 async function commit(kind:"observe"|"link"){if(!accessCurrent())return;const current=stateRef.current;if(!current||!workspace?.permission||busyRef.current||blocked)return;let journal=current.journal?.status==="uncertain"?current.journal:null;
  if(!journal){if(!reviewed||word!==(kind==="observe"?"RECORD":"LINK"))return;const d=current.draft;let command:unknown;let label:string;
   if(kind==="observe"){const packageRow=workspace.packages.find(p=>p.packageId===d.packageId);if(!packageRow||!/^[0-9]{1,5}$/.test(d.quantityMl)){setNotice("Choose a wine and enter whole ml sold.");return;}command={version:1,kind:"observe",sourceSystem:"manual_pos",sourceEventId:d.sourceEventId,sourceRevision:d.sourceRevision,packageId:d.packageId,quantityMl:Number(d.quantityMl),financialStatus:d.financialStatus,occurredAt:d.occurredAt,sourceRef:d.sourceRef,provenance:"manual"};label=`${packageRow.label} · ${d.financialStatus} · ${d.quantityMl} ml · till record ${d.sourceEventId} (version ${d.sourceRevision}) · ${d.sourceRef}`;
   }else{const observation=actionablePosSales(workspace).find(o=>o.id===d.observationId);const pours=matchingPosPours(workspace,d.observationId??"");const event=pours.find(e=>e.id===d.physicalEventId);if(!observation||!event){setNotice("Choose a sale that isn’t matched yet and the pour that matches it.");return;}command={version:1,kind:"link",observationId:observation.id,physicalEventId:event.id};label=`Till record ${observation.sourceEventId} (version ${observation.sourceRevision}) · ${observation.quantityMl} ml sale · pour ref ${refsFor(pours.map(e=>e.id))(event.id)} · ${event.quantityMl} ml poured`;}
   const p=posRequestSchema.safeParse({actorUserId,scope,operationKey:crypto.randomUUID(),command});if(!p.success||p.data.command.kind==="observe"&&Date.parse(p.data.command.occurredAt)>Date.now()){setNotice("Check the till record, its version, a date in the past and whole ml from 1 to 30,000.");return;}journal={request:p.data,label,status:"uncertain"};const begun=beginPosOperation({...current,journal},current.journal);if(!begun){restoreFresh();setNotice("The saved sales record changed in another tab. Check it before entering another.");return;}restore(begun);journal=begun.journal;if(!journal||journal.status!=="uncertain")return;
  }
  else{const fresh=beginPosOperation(current,current.journal);if(!fresh){restoreFresh();setNotice("The saved sales record changed in another tab. Check it before sending again.");return;}restore(fresh);journal=fresh.journal;if(!journal||journal.status!=="uncertain")return;}
  const epoch=generation.current;busyRef.current=true;setBusy(true);setReviewed(false);setWord("");setNotice("");const outcome=await submitPos(journal.request);if(!accessCurrent()||epoch!==generation.current)return;const advanced=advancePosOutcome(journal.request,outcome);
  if(accessCurrent()&&epoch===generation.current){busyRef.current=false;setBusy(false);if(!advanced){restoreFresh();setBlocked(true);setNotice("The reply couldn’t be saved on this device. Reload the page before continuing.");return;}stateRef.current=advanced;setState(advanced);if(advanced.journal?.status==="confirmed")setRevision(v=>v+1);}
 }
 if(!opened)return<SectionRow className={SECTION_ROW_SURFACE} label="Sales records" hint="Enter sales by hand and match them to pours. Stock never changes here." onClick={()=>setOpened(true)}/>;
 if(!workspace)return<section aria-live="polite" className="rounded-card border border-rule bg-surface p-md shadow-card">
<p>{notice||"Loading sales records…"}</p>{notice&&<PressButton onClick={()=>setRevision(v=>v+1)}>Try loading sales records again</PressButton>}</section>;
 const pending=state?.journal?.status==="uncertain";const locked=busy||blocked||pending||!workspace.permission;const sales=actionablePosSales(workspace);const selectedSale=sales.some(o=>o.id===state?.draft.observationId);const matches=selectedSale?matchingPosPours(workspace,state?.draft.observationId??""):[];const pourRef=refsFor(matches.map(e=>e.id));const selectedPour=matches.some(e=>e.id===state?.draft.physicalEventId);
 return<section className="space-y-md rounded-card border border-rule bg-surface p-md shadow-card">
<header>
<h3 className="font-serif text-subheading">Sales entered by hand</h3>
<p className="mt-xs text-control">Sales, voids and refunds are kept apart from counts and pours. They never change stock, and a void or refund never puts a bottle back.</p>
<p className="mt-xs text-control text-grey">No till system is connected and no prices are kept. Each till record is saved once, even if it is sent twice.</p>
</header>
 {!workspace.permission&&<p role="status">You don’t have access to sales records here. Nothing was read.</p>}{notice&&<p role="alert">{notice}</p>}{blocked&&<div role="alert">
<p>This device can’t save your sales edits, so nothing can be sent.</p>
<PressButton onClick={()=>{try{const current=readPosRecovery(actorUserId,scope);if(persist(current))setNotice("");}catch{setBlocked(true);}}}>Try saving sales edits again</PressButton>
</div>}
 {state?.journal&&<div aria-live="polite" className="break-words rounded-card border border-rule p-sm">
<h4 className="font-serif text-subheading">{pending?"Sales record not confirmed yet":state.journal.status==="confirmed"?"Sales record saved":"Sales record refused"}</h4>
<p className="mt-xs text-control">{state.journal.label}</p>
<p className="mt-xs text-control">Reference {shortRef(state.journal.request.operationKey)} · stock not changed</p>{state.journal.receipt&&<p className="mt-xs text-control">Saved as {shortRef(state.journal.receipt.observationId)}{state.journal.receipt.replayed?" · already saved before":""}</p>}{pending&&<PressButton className="mt-sm" disabled={busy||blocked||!workspace.permission} onClick={()=>void commit(state.journal!.request.command.kind)}>Check and send the sales record again</PressButton>}{state.journal.status==="rejected"&&<PressButton className="mt-sm" disabled={busy||blocked} onClick={()=>clear(false)}>Clear the refused sales record</PressButton>}{state.journal.status==="confirmed"&&<PressButton className="mt-sm" disabled={busy||blocked} onClick={()=>clear(true)}>Enter another sales record</PressButton>}</div>}
 {workspace.permission&&state&&<ActionIsland label="Enter a sale by hand" title="Record a sale, void or refund. Stock doesn’t change." dirty={blocked} blockedMessage="Save or clear the sales edits before closing this.">
<div className="space-y-sm">
<label className="block text-control">Wine and bottle size<SelectField aria-label="Wine and bottle size" className={INPUT} value={state.draft.packageId??""} disabled={locked} onChange={e=>change({packageId:e.target.value||null})}>
<option value="">Choose a wine</option>{workspace.packages.map(p=>
<option key={p.packageId} value={p.packageId}>{p.label}</option>)}</SelectField>
</label>
 {([ ["sourceEventId","Till record number",200],["sourceRevision","Till record version",100],["sourceRef","Where it came from",200],["occurredAt","When it happened (date, time and time zone, like 2026-10-11T19:30:00+01:00)",50],["quantityMl","ml sold",5] ] as const).map(([field,label,max])=>
<label key={field} className="block text-control">{label}<input aria-label={label} className={INPUT} type="text" inputMode={field==="quantityMl"?"numeric":undefined} maxLength={max} value={state.draft[field]} disabled={locked} onChange={e=>change({[field]:e.target.value})}/>
</label>)}<label className="block text-control">Type of record<SelectField aria-label="Type of record" className={INPUT} value={state.draft.financialStatus} disabled={locked} onChange={e=>change({financialStatus:e.target.value as PosRecovery["draft"]["financialStatus"]})}>{["sale","void","refund"].map(v=>
<option key={v}>{v}</option>)}</SelectField>
</label>
<label className="flex min-h-11 items-start gap-sm text-control">
<input type="checkbox" className="mt-xs size-5 shrink-0" checked={reviewed} disabled={locked} onChange={e=>setReviewed(e.target.checked)}/>
<span>I checked the till record, its type and the ml. This doesn’t change stock.</span>
</label>
<label className="block text-control">Type RECORD to confirm<input aria-label="Type RECORD to confirm" className={INPUT} maxLength={6} value={word} disabled={locked} onChange={e=>setWord(e.target.value)}/>
</label>
<PressButton disabled={locked||!reviewed||word!=="RECORD"} onClick={()=>void commit("observe")}>Save sales record</PressButton>
</div>
</ActionIsland>}
 {workspace.permission&&<details className="rounded-card border border-rule bg-surface px-md shadow-card">
<summary className="flex min-h-12 cursor-pointer items-center rounded-[14px] text-control focus-ring">Test sales files</summary>
<div className="space-y-sm pb-md">
<p className="text-control text-grey">For setup and testing only. These tools read Terroir’s own made-up sales files. They can’t read a file from your till, and nothing here changes stock.</p>
 <PosImportPanel key={`import:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={actorUserId} scope={scope} onConfirmed={()=>setRevision(v=>v+1)}/>
 <PosMappingPanel key={`mapping:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={actorUserId} scope={scope}/>
 <PosMappingImportPanel key={`import-v2:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={actorUserId} scope={scope} priorRevisions={workspace.observations} onConfirmed={()=>setRevision(v=>v+1)}/>
</div>
</details>}
 {workspace.permission&&<PosExceptions key={`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} workspace={workspace}/>}
 {workspace.permission&&state&&<ActionIsland label="Match a sale to a pour" title="Match one sale to a pour already recorded" dirty={blocked} blockedMessage="Save or clear the sales edits before closing this.">
<div className="space-y-sm">
<p className="text-control">Only a sale and a pour that aren’t matched yet, aren’t undone, and have the same wine and ml can be matched. Matching doesn’t add a pour or change a count.</p>
<label className="block text-control">Sale not matched yet<SelectField aria-label="Sale not matched yet" className={INPUT} value={state.draft.observationId??""} disabled={locked} onChange={e=>change({observationId:e.target.value||null,physicalEventId:null})}>
<option value="">Choose a sale</option>{state.draft.observationId&&!selectedSale&&<option value={state.draft.observationId}>Saved choice needs checking · ref {shortRef(state.draft.observationId)}</option>}{sales.map(o=>
<option key={o.id} value={o.id}>Till record {o.sourceEventId} (version {o.sourceRevision}) · {o.quantityMl} ml · {readableTime(o.occurredAt)}</option>)}</SelectField>
</label>
{state.draft.observationId&&!selectedSale&&<p role="status" className="text-control">The saved sale can’t be matched now: it may already be matched, or it has more than one version. Your choice is kept until you change it.</p>}
<label className="block text-control">Pour that matches<SelectField aria-label="Pour that matches" className={INPUT} value={state.draft.physicalEventId??""} disabled={locked} onChange={e=>change({physicalEventId:e.target.value||null})}>
<option value="">Choose a pour</option>{state.draft.physicalEventId&&!selectedPour&&<option value={state.draft.physicalEventId}>Saved choice needs checking · ref {shortRef(state.draft.physicalEventId)}</option>}{matches.map(e=>
<option key={e.id} value={e.id}>{e.quantityMl} ml · {readableTime(e.occurredAt)} · ref {pourRef(e.id)}</option>)}</SelectField>
</label>{state.draft.physicalEventId&&!selectedPour&&<p role="status" className="text-control">The saved pour can’t be matched now: it may already be matched, undone, or a different wine or ml. Your choice is kept until you change it.</p>}{!matches.length&&<p className="text-control text-grey">No unmatched pour has the same wine and ml as this sale.</p>}<label className="flex min-h-11 items-start gap-sm text-control">
<input type="checkbox" className="mt-xs size-5 shrink-0" checked={reviewed} disabled={locked} onChange={e=>setReviewed(e.target.checked)}/>
<span>I checked this sale and this pour. Matching them doesn’t change stock.</span>
</label>
<label className="block text-control">Type LINK to confirm<input aria-label="Type LINK to confirm" className={INPUT} maxLength={4} value={word} disabled={locked} onChange={e=>setWord(e.target.value)}/>
</label>
<PressButton disabled={locked||!selectedSale||!selectedPour||!reviewed||word!=="LINK"} onClick={()=>void commit("link")}>Match sale to pour</PressButton>
</div>
</ActionIsland>}
 </section>;
}

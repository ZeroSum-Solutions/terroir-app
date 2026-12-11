"use client";
import { FeatureAccessBoundary } from "../service/feature-access";
import { useWorkspaceAccess } from "../service/workspace-access";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { useCallback,useEffect,useRef,useState,useLayoutEffect } from "react";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { CustodyScope } from "@/domains/custody/contract";
import { posRequestSchema,type PosWorkspace } from "@/domains/pilot/pos/contract";
import { readPosRecovery,savePosRecovery,beginPosOperation,clearPosOperation,advancePosOutcome,type PosRecovery } from "@/domains/pilot/pos/recovery";
import { loadPos,submitPos } from "./pos-api";
import { actionablePosSales,matchingPosPours } from "@/domains/pilot/pos/exceptions";
import { PosExceptions } from "./pos-exceptions";
import { PosImportPanel } from "./pos-import-panel";
import { PosMappingPanel } from "./pos-mapping-panel";
import { PosMappingImportPanel } from "./pos-mapping-import-panel";
const INPUT="mt-xs min-h-12 w-full rounded-[14px] border border-rule bg-surface px-sm py-xs text-base focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
const posGranted=(value:PosWorkspace)=>value.permission;
export function PosPanel({actorUserId,scope}:{actorUserId:string;scope:CustodyScope}){
 const {actorId,tenantId,venueId}=scope;
 const verify=useCallback((signal:AbortSignal)=>loadPos(actorUserId,{actorId,tenantId,venueId},signal),[actorUserId,actorId,tenantId,venueId]);
 return <FeatureAccessBoundary key={`${actorUserId}:${actorId}:${tenantId}:${venueId}`} verify={verify} admitted={posGranted} deniedMessage="No commercial rows were read. Access to this feature is no longer assigned.">{authority=><PosWorkspacePanel actorUserId={actorUserId} scope={scope} authority={authority}/>}</FeatureAccessBoundary>;
}
function PosWorkspacePanel({actorUserId,scope,authority}:{actorUserId:string;scope:CustodyScope;authority?:PosWorkspace}){
 const accessCurrent=useWorkspaceAccess();
 const[opened,setOpened]=useState(false);const[revision,setRevision]=useState(0);const[loaded,setLoaded]=useState<{key:string;value:PosWorkspace;authority?:PosWorkspace}|null>(null);const[state,setState]=useState<PosRecovery|null>(null);const stateRef=useRef<PosRecovery|null>(null);const[blocked,setBlocked]=useState(false);const[notice,setNotice]=useState("");const[busy,setBusy]=useState(false);const busyRef=useRef(false);const generation=useRef(0);const[reviewed,setReviewed]=useState(false);const[word,setWord]=useState("");
 const authorityRef=useRef(authority);useLayoutEffect(()=>{authorityRef.current=authority;},[authority]);
 const key=`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}:${revision}`;const workspace=authority&&loaded?.authority!==authority?authority:loaded?.key===key?loaded.value:null;
 const invalidate=useCallback(()=>{generation.current++;},[]);
 useEffect(()=>{const changed=(event:Event)=>{if(isPilotVisibilityCheck(event)){if(!stateRef.current)setRevision(v=>v+1);generation.current++;setReviewed(false);setWord("");busyRef.current=false;setBusy(false);return;}invalidate();setLoaded(null);setReviewed(false);setWord("");setRevision(v=>v+1);};window.addEventListener("terroir:session-changed",changed);return()=>window.removeEventListener("terroir:session-changed",changed);},[invalidate]);
 useEffect(()=>{const guard=(e:Event)=>{if(blocked)e.preventDefault();};window.addEventListener("terroir:workspace-navigation",guard);return()=>window.removeEventListener("terroir:workspace-navigation",guard);},[blocked]);
 useEffect(()=>{if(!opened)return;const epoch=++generation.current;const controller=new AbortController();void Promise.resolve().then(()=>{if(epoch!==generation.current)return;setNotice("");setReviewed(false);setWord("");setBusy(false);busyRef.current=false;return loadPos(actorUserId,scope,controller.signal);}).then(w=>{if(!w||epoch!==generation.current)return;setLoaded({key,value:w,authority:authorityRef.current});try{const current=readPosRecovery(actorUserId,scope);stateRef.current=current;setState(current);setBlocked(false);}catch{stateRef.current=null;setState(null);setBlocked(true);}}).catch(e=>{if(epoch===generation.current)setNotice(e instanceof Error?e.message:"POS observations unavailable.");});return()=>{controller.abort();invalidate();};},[opened,key,actorUserId,scope,invalidate]);
 function restore(next:PosRecovery){stateRef.current=next;setState(next);setBlocked(false);}
 function restoreFresh(){try{restore(readPosRecovery(actorUserId,scope));return true;}catch{setBlocked(true);return false;}}
 function persist(next:PosRecovery){if(!accessCurrent())return false;if(!savePosRecovery(next)){restoreFresh();setBlocked(true);setNotice("POS edits could not be retained. Restore recovery storage before sending or leaving.");return false;}return restoreFresh();}
 function clear(resetDraft:boolean){if(!accessCurrent())return;const expected=stateRef.current?.journal;if(!expected)return;const cleared=clearPosOperation(actorUserId,scope,expected,resetDraft);if(!cleared){restoreFresh();setNotice("The retained POS operation changed. Review its current receipt before clearing.");return;}restore(cleared);setReviewed(false);setWord("");}
 function change(patch:Partial<PosRecovery["draft"]>){if(!accessCurrent())return;const current=stateRef.current;if(!current||blocked||busyRef.current||current.journal?.status==="uncertain")return;if(persist({...current,draft:{...current.draft,...patch}})){setReviewed(false);setWord("");}}
 async function commit(kind:"observe"|"link"){if(!accessCurrent())return;const current=stateRef.current;if(!current||!workspace?.permission||busyRef.current||blocked)return;let journal=current.journal?.status==="uncertain"?current.journal:null;
  if(!journal){if(!reviewed||word!==(kind==="observe"?"RECORD":"LINK"))return;const d=current.draft;let command:unknown;let label:string;
   if(kind==="observe"){const packageRow=workspace.packages.find(p=>p.packageId===d.packageId);if(!packageRow||!/^[0-9]{1,5}$/.test(d.quantityMl)){setNotice("Choose an approved stocked format and whole commercial ml.");return;}command={version:1,kind:"observe",sourceSystem:"manual_pos",sourceEventId:d.sourceEventId,sourceRevision:d.sourceRevision,packageId:d.packageId,quantityMl:Number(d.quantityMl),financialStatus:d.financialStatus,occurredAt:d.occurredAt,sourceRef:d.sourceRef,provenance:"manual"};label=`${packageRow.label} · ${d.financialStatus} · ${d.quantityMl} ml · external ${d.sourceEventId} revision ${d.sourceRevision} · ${d.sourceRef}`;
   }else{const observation=actionablePosSales(workspace).find(o=>o.id===d.observationId);const event=matchingPosPours(workspace,d.observationId??"").find(e=>e.id===d.physicalEventId);if(!observation||!event){setNotice("Choose an unlinked sale and its matching existing pour.");return;}command={version:1,kind:"link",observationId:observation.id,physicalEventId:event.id};label=`${observation.sourceEventId} revision ${observation.sourceRevision} · ${observation.quantityMl} ml sale · existing pour ${event.id} at ${event.occurredAt}`;}
   const p=posRequestSchema.safeParse({actorUserId,scope,operationKey:crypto.randomUUID(),command});if(!p.success||p.data.command.kind==="observe"&&Date.parse(p.data.command.occurredAt)>Date.now()){setNotice("Review the source, revision, valid past date and whole volume from 1 to 30000 ml.");return;}journal={request:p.data,label,status:"uncertain"};const begun=beginPosOperation({...current,journal},current.journal);if(!begun){restoreFresh();setNotice("The retained POS operation changed. Review its current receipt before starting another command.");return;}restore(begun);journal=begun.journal;if(!journal||journal.status!=="uncertain")return;
  }
  else{const fresh=beginPosOperation(current,current.journal);if(!fresh){restoreFresh();setNotice("The retained POS operation changed. Review its current receipt before retrying.");return;}restore(fresh);journal=fresh.journal;if(!journal||journal.status!=="uncertain")return;}
  const epoch=generation.current;busyRef.current=true;setBusy(true);setReviewed(false);setWord("");setNotice("");const outcome=await submitPos(journal.request);if(!accessCurrent()||epoch!==generation.current)return;const advanced=advancePosOutcome(journal.request,outcome);
  if(accessCurrent()&&epoch===generation.current){busyRef.current=false;setBusy(false);if(!advanced){restoreFresh();setBlocked(true);setNotice("The response could not advance its retained operation. Reload recovery storage before continuing.");return;}stateRef.current=advanced;setState(advanced);if(advanced.journal?.status==="confirmed")setRevision(v=>v+1);}
 }
 if(!opened)return<section className="rounded-card border border-rule p-md">
<h3 className="font-serif text-subheading">Sales records</h3>
<p className="mt-xs text-control">Manual POS records and existing pour links do not deplete stock. No live POS connector is configured.</p>
<PressButton className="mt-sm" onClick={()=>setOpened(true)}>Open manual POS corroboration</PressButton>
</section>;
 if(!workspace)return<section aria-live="polite" className="rounded-card border border-rule p-md">
<p>{notice||"Loading scoped POS permission and observations…"}</p>{notice&&<PressButton onClick={()=>setRevision(v=>v+1)}>Retry POS read</PressButton>}</section>;
 const pending=state?.journal?.status==="uncertain";const locked=busy||blocked||pending||!workspace.permission;const sales=actionablePosSales(workspace);const selectedSale=sales.some(o=>o.id===state?.draft.observationId);const matches=selectedSale?matchingPosPours(workspace,state?.draft.observationId??""):[];const selectedPour=matches.some(e=>e.id===state?.draft.physicalEventId);
 return<section className="space-y-md rounded-card border border-rule p-md">
<header>
<h3 className="font-serif text-subheading">Manual sales records</h3>
<p className="mt-xs text-control">Commercial sale, void and refund records remain separate from physical counts and pours. Stock effect: none. A void or refund never restores inventory.</p>
<p className="mt-xs text-control text-grey">No live connector or financial cost is included. The same external record and revision are saved only once.</p>
</header>
 {!workspace.permission&&<p role="status">POS reconciliation access is not assigned. No commercial rows were read.</p>}{notice&&<p role="alert">{notice}</p>}{blocked&&<div role="alert">
<p>Recovery storage cannot retain POS edits. No command can submit.</p>
<PressButton onClick={()=>{try{const current=readPosRecovery(actorUserId,scope);if(persist(current))setNotice("");}catch{setBlocked(true);}}}>Retry POS recovery storage</PressButton>
</div>}
 {state?.journal&&<div aria-live="polite" className="break-words rounded-card border border-rule p-sm">
<h4 className="font-serif text-subheading">{pending?"POS confirmation uncertain":state.journal.status==="confirmed"?"POS record confirmed":"POS operation rejected"}</h4>
<p className="mt-xs text-control">{state.journal.label}</p>
<p className="mt-xs text-control">Operation {state.journal.request.operationKey} · stock effect none</p>{state.journal.receipt&&<p className="mt-xs text-control">Observation {state.journal.receipt.observationId}{state.journal.receipt.replayed?" · operation replay confirmed":""}</p>}{pending&&<PressButton className="mt-sm" disabled={busy||blocked||!workspace.permission} onClick={()=>void commit(state.journal!.request.command.kind)}>Retry exact saved POS operation</PressButton>}{state.journal.status==="rejected"&&<PressButton className="mt-sm" disabled={busy||blocked} onClick={()=>clear(false)}>Clear rejected POS operation</PressButton>}{state.journal.status==="confirmed"&&<PressButton className="mt-sm" disabled={busy||blocked} onClick={()=>clear(true)}>Start another commercial record</PressButton>}</div>}
 {workspace.permission&&state&&<ActionIsland label="Review a manual POS observation" title="Record commercial evidence without changing stock" dirty={blocked} blockedMessage="Restore POS recovery storage before closing.">
<div className="space-y-sm">
<label className="block text-control">Approved stocked format<select aria-label="Approved stocked format" className={INPUT} value={state.draft.packageId??""} disabled={locked} onChange={e=>change({packageId:e.target.value||null})}>
<option value="">Choose a format</option>{workspace.packages.map(p=>
<option key={p.packageId} value={p.packageId}>{p.label}</option>)}</select>
</label>
 {([ ["sourceEventId","External POS record ID",200],["sourceRevision","External record revision",100],["sourceRef","Source reference",200],["occurredAt","Occurred at (ISO date with timezone)",50],["quantityMl","Commercial volume ml",5] ] as const).map(([field,label,max])=>
<label key={field} className="block text-control">{label}<input aria-label={label} className={INPUT} type="text" inputMode={field==="quantityMl"?"numeric":undefined} maxLength={max} value={state.draft[field]} disabled={locked} onChange={e=>change({[field]:e.target.value})}/>
</label>)}<label className="block text-control">Commercial status<select aria-label="Commercial status" className={INPUT} value={state.draft.financialStatus} disabled={locked} onChange={e=>change({financialStatus:e.target.value as PosRecovery["draft"]["financialStatus"]})}>{["sale","void","refund"].map(v=>
<option key={v}>{v}</option>)}</select>
</label>
<label className="flex min-h-11 items-start gap-sm text-control">
<input type="checkbox" className="mt-xs size-5 shrink-0" checked={reviewed} disabled={locked} onChange={e=>setReviewed(e.target.checked)}/>
<span>I reviewed this manual commercial source, status and volume. It will not create a physical stock effect.</span>
</label>
<label className="block text-control">Type RECORD to confirm<input aria-label="Type RECORD to confirm" className={INPUT} maxLength={6} value={word} disabled={locked} onChange={e=>setWord(e.target.value)}/>
</label>
<PressButton disabled={locked||!reviewed||word!=="RECORD"} onClick={()=>void commit("observe")}>Retain and record POS observation</PressButton>
</div>
</ActionIsland>}
 {workspace.permission&&<PosImportPanel key={`import:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={actorUserId} scope={scope} onConfirmed={()=>setRevision(v=>v+1)}/>}
 {workspace.permission&&<PosMappingPanel key={`mapping:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={actorUserId} scope={scope}/>}
 {workspace.permission&&<PosMappingImportPanel key={`import-v2:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} actorUserId={actorUserId} scope={scope} priorRevisions={workspace.observations} onConfirmed={()=>setRevision(v=>v+1)}/>}
 {workspace.permission&&<PosExceptions key={`${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`} workspace={workspace}/>}
 {workspace.permission&&state&&<ActionIsland label="Link an existing pour" title="Corroborate one sale with an existing physical event" dirty={blocked} blockedMessage="Restore POS recovery storage before closing.">
<div className="space-y-sm">
<p className="text-control">Only an unlinked sale and an unlinked, non-undone pour of the same format and ml can match. This creates no pour or count correction.</p>
<label className="block text-control">Unlinked commercial sale<select aria-label="Unlinked commercial sale" className={INPUT} value={state.draft.observationId??""} disabled={locked} onChange={e=>change({observationId:e.target.value||null,physicalEventId:null})}>
<option value="">Choose a sale</option>{state.draft.observationId&&!selectedSale&&<option value={state.draft.observationId}>Retained sale selection requires review · {state.draft.observationId}</option>}{sales.map(o=>
<option key={o.id} value={o.id}>{o.sourceEventId} revision {o.sourceRevision} · {o.quantityMl} ml · {o.occurredAt}</option>)}</select>
</label>
{state.draft.observationId&&!selectedSale&&<p role="status" className="text-control">The retained sale is no longer an actionable unlinked sale. Its revision may be ambiguous or it may already be linked. Review the evidence; the retained selection has not been cleared.</p>}
<label className="block text-control">Existing matching pour<select aria-label="Existing matching pour" className={INPUT} value={state.draft.physicalEventId??""} disabled={locked} onChange={e=>change({physicalEventId:e.target.value||null})}>
<option value="">Choose a ledger event</option>{state.draft.physicalEventId&&!selectedPour&&<option value={state.draft.physicalEventId}>Retained pour requires review · {state.draft.physicalEventId}</option>}{matches.map(e=>
<option key={e.id} value={e.id}>{e.quantityMl} ml · {e.occurredAt} · physical event {e.id}</option>)}</select>
</label>{state.draft.physicalEventId&&!selectedPour&&<p role="status" className="text-control">The retained pour is not an eligible match in this evidence read. It may be linked, undone or a different format or volume. The retained selection has not been cleared.</p>}{!matches.length&&<p className="text-control text-grey">No matching unlinked physical event is available for this sale.</p>}<label className="flex min-h-11 items-start gap-sm text-control">
<input type="checkbox" className="mt-xs size-5 shrink-0" checked={reviewed} disabled={locked} onChange={e=>setReviewed(e.target.checked)}/>
<span>I reviewed this commercial sale and existing physical pour. Linking them does not change stock.</span>
</label>
<label className="block text-control">Type LINK to confirm<input aria-label="Type LINK to confirm" className={INPUT} maxLength={4} value={word} disabled={locked} onChange={e=>setWord(e.target.value)}/>
</label>
<PressButton disabled={locked||!selectedSale||!selectedPour||!reviewed||word!=="LINK"} onClick={()=>void commit("link")}>Retain and link existing pour</PressButton>
</div>
</ActionIsland>}
 </section>;
}

"use client";
import styles from "../service/pilot-flow.module.css";
import { CapsuleThumb } from "@/components/terroir-ui/capsule-thumb";
import { useCallback,useEffect,useLayoutEffect,useRef,useState } from "react";
import { useRouter } from "next/navigation";
import { PressButton } from "@/components/terroir-ui/press-button";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { adviceResultSchema,type AdviceWorkspace,type AdviceCandidate,type AdviceRequest,assertionRequestSchema,sameAdviceScope } from "@/domains/pilot/advice/contract";
import { readAdviceDraft,readAdviceDraftSnapshot,saveAdviceDraft,beginAdviceJournal,settleAdviceJournal,clearAdviceJournal,adviceStorageKey,adviceStorage,retryHeldAdviceDraft,sameAdviceJournalIdentity,type AdviceDraft } from "@/domains/pilot/advice/recovery";
import { evidenceStatus } from "@/domains/pilot/advice/evaluate";
import { availableCandidates, searchCandidates, selectedCandidates, shortlistContext, consentBinding, SHORTLIST_LIMIT, type EvidenceFilter } from "./shortlist";
import { loadDiscovery,requestAdvice,recheckWine,submitAssertion } from "./discovery-api";
import type { z } from "zod";
const INPUT="min-h-12 w-full rounded-[14px] border border-rule bg-surface px-sm py-xs text-base focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
function wineLabel(c:AdviceCandidate){return `${c.producerName} · ${c.wineName} · ${c.vintageYear??c.vintageKind} · ${c.volumeMl} ml`;}
function hasDraftWork(d:AdviceDraft){return Boolean(d.journal||d.query||d.selectedPackageIds?.length||d.assertion.packageId||d.assertion.sourceRef||d.assertion.observedAt||d.assertion.grapes||d.assertion.style||d.assertion.sweetness||d.assertion.body);}
function storedRaw(d:AdviceDraft):string|null|undefined {try{return adviceStorage()?.getItem(adviceStorageKey(d.scope));}catch{return undefined;}}
export function DiscoveryClient({selectionQuery=""}:{selectionQuery?:string}){
 const router=useRouter();
 const [stockQuery,setStockQuery]=useState("");const [evidenceFilter,setEvidenceFilter]=useState<EvidenceFilter>("all");const [selectionNotice,setSelectionNotice]=useState("");
 const [consentedBinding,setConsentedBinding]=useState<string|null>(null);
 const heldDrafts=useRef(new Map<string,{draft:AdviceDraft;basisRaw:string|null|undefined}>());const [unretained,setUnretained]=useState(false);
 const holdDraft=useCallback((d:AdviceDraft,basisRaw:string|null|undefined)=>{const k=adviceStorageKey(d.scope);if(!heldDrafts.current.has(k))heldDrafts.current.set(k,{draft:d,basisRaw});setUnretained(true);},[]);
 const releaseDraft=useCallback((d:AdviceDraft)=>{heldDrafts.current.delete(adviceStorageKey(d.scope));setUnretained(heldDrafts.current.size>0);},[]);
 const [revision,setRevision]=useState(0);const [loaded,setLoaded]=useState<{key:string;workspace:AdviceWorkspace}|null>(null);const [error,setError]=useState("");const [draft,setDraft]=useState<AdviceDraft|null>(null);const draftRef=useRef<AdviceDraft|null>(null);const [blocked,setBlocked]=useState(false);const [consent,setConsent]=useState(false);const [assertConsent,setAssertConsent]=useState(false);const [assertWord,setAssertWord]=useState("");const [busy,setBusy]=useState(false);const busyRef=useRef(false);const generation=useRef(0);const [result,setResult]=useState<z.infer<typeof adviceResultSchema>|null>(null);const [availability,setAvailability]=useState<{packageId:string;destination:string;checkedAt:string}|null>(null);
 const draftRawRef=useRef<string|null|undefined>(undefined);const sessionEpoch=useRef(0);const selectionRef=useRef(selectionQuery);
 useLayoutEffect(()=>{selectionRef.current=selectionQuery;},[selectionQuery]);
 const invalidateGeneration=useCallback(()=>{generation.current++;},[]);
 const key=`${selectionQuery}:${revision}`;const workspace=loaded?.key===key?loaded.workspace:null;
 function persist(next:AdviceDraft){const basis=draftRawRef.current;if(!saveAdviceDraft(next,adviceStorage(),draftRef.current??undefined)){draftRef.current=next;setDraft(next);holdDraft(next,basis);setBlocked(true);return false;}try{const snapshot=readAdviceDraftSnapshot(next.scope);const retained=snapshot.draft;if(next.journal?.status==="uncertain"&&!sameAdviceJournalIdentity(next.journal,retained.journal))throw new Error("journal_changed");draftRef.current=retained;draftRawRef.current=snapshot.raw;setDraft(retained);releaseDraft(retained);setBlocked(false);return true;}catch{draftRef.current=next;setDraft(next);holdDraft(next,basis);setBlocked(true);return false;}}
 useEffect(()=>{const changed=()=>{sessionEpoch.current++;draftRawRef.current=undefined;generation.current++;setLoaded(null);setBlocked(false);setConsent(false);setAssertConsent(false);setAssertWord("");setAvailability(null);setResult(null);setRevision(v=>v+1);};window.addEventListener("terroir:session-changed",changed);return()=>window.removeEventListener("terroir:session-changed",changed);},[]);
 useEffect(()=>{const epoch=++generation.current;const controller=new AbortController();void Promise.resolve().then(()=>{if(epoch!==generation.current)return;setError("");setBlocked(false);setStockQuery("");setEvidenceFilter("all");setSelectionNotice("");setConsent(false);setAssertConsent(false);setAssertWord("");setAvailability(null);setResult(null);setDraft(null);draftRef.current=null;draftRawRef.current=undefined;busyRef.current=false;setBusy(false);
   return loadDiscovery(selectionQuery,controller.signal);}).then(w=>{if(!w||epoch!==generation.current)return;setLoaded({key,workspace:w});const held=heldDrafts.current.get(adviceStorageKey(w.scope));if(held){draftRef.current=held.draft;setDraft(held.draft);setBlocked(true);return;}try{const snapshot=readAdviceDraftSnapshot(w.scope);const d=snapshot.draft;draftRef.current=d;draftRawRef.current=snapshot.raw;setDraft(d);setBlocked(false);}catch{setBlocked(true);}}).catch(e=>{if(epoch===generation.current)setError(e instanceof Error?e.message:"Discovery is unavailable.");});return()=>{controller.abort();invalidateGeneration();};},[selectionQuery,key,invalidateGeneration]);
 useEffect(()=>{const guard=(e:Event)=>{if(heldDrafts.current.size>0)e.preventDefault();};window.addEventListener("terroir:workspace-navigation",guard);window.addEventListener("beforeunload",guard);return()=>{window.removeEventListener("terroir:workspace-navigation",guard);window.removeEventListener("beforeunload",guard);};},[]);
 const resetAdvice=useCallback(()=>{setConsent(false);setConsentedBinding(null);setAssertConsent(false);setAssertWord("");setResult(null);setAvailability(null);},[]);
 useEffect(()=>{if(!workspace)return;const changed=(event:StorageEvent)=>{
   if(event.key!==null&&event.key!==adviceStorageKey(workspace.scope))return;
   invalidateGeneration();resetAdvice();busyRef.current=false;setBusy(false);
   const old=draftRef.current;try{const snapshot=readAdviceDraftSnapshot(workspace.scope);const fresh=snapshot.draft;
     if(heldDrafts.current.has(adviceStorageKey(workspace.scope))||old&&hasDraftWork(old)&&(storedRaw(old)===null||old.journal?.status==="uncertain"&&!sameAdviceJournalIdentity(old.journal,fresh.journal))){if(old)holdDraft(old,draftRawRef.current);setBlocked(true);setError("The retained draft changed in another tab. Keep its original identity and review recovery before sending.");return;}
     draftRef.current=fresh;draftRawRef.current=snapshot.raw;setDraft(fresh);setBlocked(false);
   }catch{if(old&&hasDraftWork(old))holdDraft(old,draftRawRef.current);setBlocked(true);}
 };window.addEventListener("storage",changed);return()=>window.removeEventListener("storage",changed);},[workspace,invalidateGeneration,resetAdvice,holdDraft]);
 function change(patch:Partial<AdviceDraft>){if(busyRef.current||blocked)return;const d=draftRef.current;if(d)persist({...d,...patch});resetAdvice();}
 function toggleWine(c:AdviceCandidate){const d=draftRef.current;if(!d||blocked||busyRef.current)return;const ids=d.selectedPackageIds??[];
   if(!ids.includes(c.packageId)&&ids.length>=SHORTLIST_LIMIT){setSelectionNotice("Eight formats are selected. Remove one before adding another.");return;}
   change({selectedPackageIds:ids.includes(c.packageId)?ids.filter(id=>id!==c.packageId):[...ids,c.packageId]});setSelectionNotice("");
 }
 async function evaluate(){const d=draftRef.current;if(!workspace||!d||blocked||!consent||busyRef.current||workspace.providerStatus!=="configured")return;let request:AdviceRequest;try{
   const snapshot=readAdviceDraftSnapshot(workspace.scope);const fresh=snapshot.draft;if(d.journal?.status==="uncertain"&&!sameAdviceJournalIdentity(d.journal,fresh.journal)||hasDraftWork(d)&&storedRaw(d)===null){holdDraft(d,draftRawRef.current);setBlocked(true);resetAdvice();setError("Your retained draft is missing or changed. Restore its original identity before sending.");return;}if(JSON.stringify(fresh)!==JSON.stringify(d)){draftRef.current=fresh;draftRawRef.current=snapshot.raw;setDraft(fresh);resetAdvice();setError("Your saved request changed. Review the shortlist and consent again.");return;}
   const shortlist=selectedCandidates(workspace.candidates,d.selectedPackageIds??[]);if(!shortlist?.length){resetAdvice();setError("Select one to eight available formats before requesting advice.");return;}
   if(consentedBinding!==consentBinding(workspace.scope,d.task,d.query,shortlist)){resetAdvice();setError("The request or sourced traits changed. Review the private context and consent again.");return;}
   request={scope:workspace.scope,requestId:crypto.randomUUID(),task:d.task,query:d.query.trim(),consent:true,consentVersion:"wine-advice-private-v1",context:shortlistContext(shortlist)};
 }catch{if(hasDraftWork(d))holdDraft(d,undefined);setBlocked(true);resetAdvice();return;}const epoch=generation.current;busyRef.current=true;setBusy(true);setConsent(false);setResult(null);setError("");try{const r=await requestAdvice(request);if(epoch===generation.current)setResult(r);}catch(e){if(epoch===generation.current)setError(e instanceof Error?e.message:"Advice unavailable.");}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 async function retryStorage(){if(!workspace||busyRef.current)return;const epoch=++generation.current;resetAdvice();busyRef.current=true;setBusy(true);setError("");try{
   const freshWorkspace=await loadDiscovery(selectionQuery);if(epoch!==generation.current)return;if(!sameAdviceScope(freshWorkspace.scope,workspace.scope))throw new Error("Recovery access changed. Sign in to the original workspace.");
   const record=heldDrafts.current.get(adviceStorageKey(workspace.scope));const old=record?.draft??draftRef.current;let retained:AdviceDraft;
   if(record||old?.journal?.status==="uncertain"){
     const recovered=old?retryHeldAdviceDraft(old,record?.basisRaw):null;if(!recovered){if(old)holdDraft(old,record?.basisRaw);throw new Error("The original draft cannot be restored over unreadable or different saved work. Its identity remains in this tab.");}retained=recovered;
   }else retained=readAdviceDraft(workspace.scope);
   const snapshot=readAdviceDraftSnapshot(retained.scope);if(JSON.stringify(snapshot.draft)!==JSON.stringify(retained))throw new Error("Recovery changed again");draftRef.current=retained;draftRawRef.current=snapshot.raw;setDraft(retained);releaseDraft(retained);setLoaded({key,workspace:freshWorkspace});setBlocked(false);
 }catch{if(epoch===generation.current){setBlocked(true);setError("Recovery could not be verified. Saved bytes stay untouched, and unretained work remains in this tab. Restore access and browser storage, then retry.");}}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 async function check(c:AdviceCandidate){if(!workspace||busyRef.current||blocked)return;const epoch=generation.current;busyRef.current=true;setBusy(true);setAvailability(null);setError("");try{const r=await recheckWine(workspace.scope,c.packageId);if(epoch===generation.current){if(r.available&&r.destination)setAvailability({packageId:c.packageId,destination:r.destination,checkedAt:r.checkedAt});else setError("This wine is no longer available. Refresh your stock.");}}catch(e){if(epoch===generation.current)setError(e instanceof Error?e.message:"Availability unavailable.");}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 function changeAssertion(patch:Partial<AdviceDraft["assertion"]>){const d=draftRef.current;if(d)change({assertion:{...d.assertion,...patch}});}
 async function continueWine(c:AdviceCandidate){if(!workspace||busyRef.current||blocked)return;const epoch=generation.current;busyRef.current=true;setBusy(true);setError("");setAvailability(null);try{const r=await recheckWine(workspace.scope,c.packageId);if(epoch!==generation.current)return;if(!r.available||!r.destination){setError("This wine is no longer available. Refresh your stock.");return;}if(requestWorkspaceNavigation(r.destination))router.push(r.destination);}catch(e){if(epoch===generation.current)setError(e instanceof Error?e.message:"Availability unavailable.");}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 async function assertFacts(){const d=draftRef.current;if(!workspace||!d||blocked||busyRef.current||!workspace.canAssertFacts)return;const epoch=generation.current;const authEpoch=sessionEpoch.current;const selectedQuery=selectionQuery;let journal=d.journal?.status==="uncertain"?d.journal:null;
   if(!journal){if(!assertConsent||assertWord!=="ASSERT")return;const a=d.assertion;const p=assertionRequestSchema.safeParse({scope:workspace.scope,operationKey:crypto.randomUUID(),command:{version:1,packageId:a.packageId,sourceKind:a.sourceKind,sourceRef:a.sourceRef,observedAt:a.observedAt,rights:"owner-provided",consent:true,facts:{grapes:a.grapes.split(",").map(g=>g.trim()).filter(Boolean),style:a.style||null,sweetness:a.sweetness||null,body:a.body||null}}});if(!p.success||Date.parse(p.data.command.observedAt)>Date.now()){setError("Review at least one trait, source and past observation date.");return;}const c=availableCandidates(workspace.candidates).find(c=>c.packageId===a.packageId);if(!c){setError("Choose an in-stock wine before asserting facts.");return;}journal={request:p.data,label:wineLabel(c),status:"uncertain"};const frozen=beginAdviceJournal(d,journal);if(!frozen){holdDraft(d,undefined);setBlocked(true);setError("The assertion was not sent because its draft could not be retained. Retry recovery storage first.");return;}draftRef.current=frozen;draftRawRef.current=JSON.stringify(frozen);setDraft(frozen);}
   const sendingDraft=draftRef.current;if(!sendingDraft||!sameAdviceJournalIdentity(journal,sendingDraft.journal)){setBlocked(true);return;}const sendingBasis=draftRawRef.current;busyRef.current=true;setBusy(true);setAssertConsent(false);setAssertWord("");setError("");const outcome=await submitAssertion(journal.request);const retained=settleAdviceJournal(journal,outcome);const saved=retained!==null&&sameAdviceJournalIdentity(journal,retained.journal);if(!saved)holdDraft(sendingDraft,sendingBasis);
   const sameSession=authEpoch===sessionEpoch.current&&selectionRef.current===selectedQuery;
   if(saved&&sameSession&&!heldDrafts.current.has(adviceStorageKey(journal.request.scope))&&draftRef.current&&sameAdviceScope(draftRef.current.scope,journal.request.scope)&&sameAdviceJournalIdentity(draftRef.current.journal,journal)){draftRef.current=retained;draftRawRef.current=JSON.stringify(retained);setDraft(retained);releaseDraft(retained);}
   if(epoch===generation.current){if(!saved)setBlocked(true);else{draftRef.current=retained;setDraft(retained);}busyRef.current=false;setBusy(false);if(outcome.status==="confirmed"&&saved)setRevision(v=>v+1);}
 }
 if(!workspace)return <section aria-live="polite" className="rounded-card border border-rule p-md">
<p>{error||"Loading authorized stock…"}</p>{unretained&&<p>Unretained work remains in this tab. Restore the original account in another tab, then retry here.</p>}{error&&<><PressButton onClick={()=>setRevision(v=>v+1)}>Retry discovery</PressButton><PressButton onClick={()=>{if(requestWorkspaceNavigation("/pilot"))router.push("/pilot");}}>Open sign-in</PressButton></>}</section>;
 const pending=draft?.journal?.status==="uncertain";
 const selectionIds=draft?.selectedPackageIds??[];const shortlist=selectedCandidates(workspace.candidates,selectionIds);const stock=availableCandidates(workspace.candidates);const visible=searchCandidates(workspace.candidates,stockQuery,evidenceFilter,draft?.task??"pairing");
 const selected=stock.find(c=>c.packageId===draft?.assertion.packageId);const recommended=result?.packageId?shortlist?.find(c=>c.packageId===result.packageId):null;
 const currentBinding=draft&&shortlist?.length?consentBinding(workspace.scope,draft.task,draft.query,shortlist):null;const hasConsent=consent&&currentBinding!==null&&consentedBinding===currentBinding;
 return <div className="space-y-md">
<p className="text-body text-ink-soft">{workspace.title}. Stock checked {new Date(workspace.observedAt).toLocaleString()}. Suggestions do not reserve or consume wine.</p>
 {(blocked||unretained)&&<section role="alert" className="rounded-card border border-rule p-md">
<p>{unretained?"Unretained work remains in this tab. Return to the original workspace and account, restore browser storage, and retry there before leaving or sending an assertion. If another tab has newer saved work, retry cannot replace it. Keep this tab open and preserve its held edits before resolving that conflict.":"Recovery storage is unreadable or unavailable. Saved bytes stay untouched. You can browse, change workspace or sign out; new requests and assertions remain disabled. Unreadable recovery may contain an unconfirmed assertion; repair the saved bytes from a verified backup before retrying. This screen never discards them."}</p>
<PressButton disabled={busy} onClick={()=>void retryStorage()}>Retry recovery storage</PressButton>
</section>}
 <section className="rounded-card border border-rule p-md">
<h2 className="font-serif text-subheading">What are you serving?</h2>
<label className="mt-sm block">Request type<select aria-label="Request type" className={INPUT} value={draft?.task??"pairing"} disabled={blocked||busy} onChange={e=>change({task:e.target.value as "pairing"|"occasion"})}>
<option value="pairing">Food pairing</option>
<option value="occasion">Occasion</option>
</select>
</label>
<label className="mt-sm block">Food or occasion, with your preferences<textarea aria-label="Food or occasion" className={INPUT} maxLength={500} value={draft?.query??""} disabled={blocked||busy} onChange={e=>change({query:e.target.value})}/>
</label>
<details className="mt-sm text-control">
<summary className="min-h-11 cursor-pointer py-xs">Review the private context for this request · {selectionIds.length} of 8 formats</summary>{shortlist?.map(c=>
<div key={c.packageId} data-advice-package-id={c.packageId} className="mt-xs break-words">
<p>{wineLabel(c)}</p>{c.evidence.map(e=>
<p key={e.assertionId} data-advice-assertion-id={e.assertionId}>{e.sourceKind.replaceAll("_"," ")} · {e.observedAt} · {JSON.stringify(e.facts)}</p>)}{!c.evidence.length&&<p>No sourced traits</p>}</div>)}<p className="mt-xs">Source-reference text stays in Terroir. Provider retention terms are unavailable in this preview.</p>
</details>{selectionIds.length===0&&<p className="mt-sm text-control">Choose one to eight formats from your stock below. No wines are selected automatically.</p>}{shortlist===null&&<p role="alert" className="mt-sm text-control text-risk-ink">A selected format is no longer in this stock view. Clear the shortlist and choose available wines again.</p>}{selectionIds.length>0&&<PressButton className="mt-sm" disabled={blocked||busy} onClick={()=>change({selectedPackageIds:[]})}>Clear JEV shortlist</PressButton>}
<label className="mt-sm flex min-h-11 items-start gap-sm">
<input type="checkbox" aria-label="Consent to share this JEV request" className="mt-xs size-5 shrink-0" checked={hasConsent} disabled={blocked||busy||!shortlist?.length||workspace.providerStatus!=="configured"} onChange={e=>{setConsent(e.target.checked);setConsentedBinding(e.target.checked?currentBinding:null);}}/>
<span>For this request, share my request text, private wine labels and dated owner-provided traits with Typesafe JEV. No costs, photos or locations are sent.</span>
</label>
<PressButton tone="primary" disabled={!hasConsent||!shortlist?.length||!draft?.query.trim()||blocked||busy||workspace.providerStatus!=="configured"} onClick={()=>void evaluate()}>{busy?"Checking…":"Evaluate this request"}</PressButton>
<p className="mt-sm text-control text-grey">{workspace.providerStatus==="not_configured"?"Typed advice is not connected. Browse your available stock below; no fit ranking is produced.":"Consent resets after each request. Provider failures leave the stock list available."}</p>
</section>
 {error&&<p role="alert">{error}</p>}{result&&<section aria-live="polite" className="rounded-card border border-rule p-md">
<h2 className="font-serif text-subheading">{result.status==="recommendation"?"Read-only suggestion":result.status==="manual_review"?"More evidence needed":"Advice unavailable"}</h2>
<p className="mt-xs">{recommended?wineLabel(recommended):"Browse the stock below and make your own selection."}</p>
<p className="mt-xs text-control">{result.reason.replaceAll("_"," ")}. {result.confidence!==null?`Model confidence ${Math.round(result.confidence*100)}%; thresholds are provisional.`:"No fit ranking was produced."}</p>
<p className="mt-xs text-control">Seller and checkout unavailable: no verified offer or purchase destination.</p>
</section>}
 <section>
<h2 className="font-serif text-subheading">Available stock · {stock.length} {stock.length === 1 ? "format" : "formats"}</h2>
<p className="mt-xs text-control text-grey">This list is alphabetical, not a pairing ranking. Evidence is a dated owner assertion, not a verified universal wine fact.</p>
<div className="mt-md grid gap-sm"><label className="grid gap-xs">Search available wine, producer, vintage, format or sourced trait<input type="search" aria-label="Search available stock" className={INPUT} value={stockQuery} disabled={busy} onChange={e=>{setStockQuery(e.target.value);resetAdvice();}} /></label>
<label className="grid gap-xs">Evidence for this request<select aria-label="Evidence for this request" className={INPUT} value={evidenceFilter} disabled={busy} onChange={e=>{setEvidenceFilter(e.target.value as EvidenceFilter);resetAdvice();}}><option value="all">All evidence states</option><option value="ready">Enough traits for this request</option><option value="missing_evidence">More traits needed</option><option value="conflicting_evidence">Conflicting sources</option></select></label>
<p role="status" aria-atomic="true" className="text-control">{visible.length} matching {visible.length===1?"format":"formats"} · {selectionIds.length} of 8 selected. {selectionNotice || (selectionIds.length===8?"Remove a selected format to add another.":"Filtering does not change your shortlist.")}</p>
<PressButton disabled={busy||blocked} onClick={()=>setRevision(v=>v+1)}>Refresh authorized stock</PressButton></div>
<div className="mt-md space-y-md">{visible.map(c=>
<article key={c.packageId} className="break-words rounded-card border border-rule bg-surface p-md">
<div className={styles.wineRow}><CapsuleThumb label={`${c.vintageYear ?? (c.vintageKind === "non_vintage" ? "NV" : "Vintage unknown")} · ${c.volumeMl} ml`} /><div><h3 className={styles.wineTitle}>{c.wineName}</h3><p className="mt-xs text-control text-ink-soft">{c.producerName}</p><p className="mt-xs text-control">{c.vintageYear !== null ? <span className={styles.mono}>{c.vintageYear}</span> : c.vintageKind === "non_vintage" ? "NV" : "Vintage unknown"} · <span className={styles.mono}>{c.volumeMl}</span> ml</p></div></div>
<div className={styles.facts}><p><strong>{c.sealedPackages}</strong><span>{c.sealedPackages === 1 ? "sealed package" : "sealed packages"}</span></p><p><strong>{c.openBottles}</strong><span>{c.openBottles === 1 ? "open bottle with wine" : "open bottles with wine"}</span></p></div>
<label className="mt-sm flex min-h-11 items-center gap-sm text-control"><input type="checkbox" aria-label={`Include ${wineLabel(c)} for JEV`} aria-disabled={!selectionIds.includes(c.packageId)&&selectionIds.length>=SHORTLIST_LIMIT} className="size-5 shrink-0" checked={selectionIds.includes(c.packageId)} disabled={busy||blocked} onChange={()=>toggleWine(c)}/><span>Include for this JEV request</span></label>
<p className={`mt-xs text-control ${evidenceStatus(c,draft?.task??"pairing") !== "ready" ? styles.riskNote : ""}`}>Evidence: {evidenceStatus(c,draft?.task??"pairing").replaceAll("_"," ")}{evidenceStatus(c,draft?.task??"pairing") !== "ready" ? ". Advice cannot rank this wine for this request." : ""}</p>{c.evidence.map(e=>
<div key={e.assertionId} className="mt-xs break-words text-control text-grey">
<p>{e.sourceKind.replaceAll("_"," ")} · {e.sourceRef} · observed {new Date(e.observedAt).toLocaleString()}</p>
<p>{[...e.facts.grapes,e.facts.style,e.facts.sweetness,e.facts.body].filter(Boolean).join(" · ")}</p>
</div>)}{!c.evidence.length&&<p className="mt-xs text-control text-grey">No sourced traits. Nothing is inferred from the wine name.</p>}<div className="mt-md flex flex-wrap items-start gap-sm"><PressButton disabled={busy||blocked} onClick={()=>void check(c)}>Recheck availability</PressButton>{availability?.packageId===c.packageId&&<div className="basis-full space-y-sm">
<p className="text-control">Available when checked {new Date(availability.checkedAt).toLocaleString()}; the destination checks stock again before a write.</p>
<PressButton disabled={busy||blocked} onClick={()=>void continueWine(c)}>Continue to {workspace.scope.venueId===null?"collection":"service"}</PressButton>
</div>}{workspace.canAssertFacts&&!pending&&<PressButton disabled={busy||blocked} onClick={()=>{if(draftRef.current)change({assertion:{...draftRef.current.assertion,packageId:c.packageId}});}}>Select for sourced facts</PressButton>}</div></article>)}</div>{!stock.length?<p className="mt-sm">No in-stock wines are visible in this workspace.</p>:!visible.length?<p className="mt-sm">No available formats match this search and evidence filter. Your shortlist is unchanged.</p>:null}</section>
 {draft?.journal&&<section aria-live="polite" className="rounded-card border border-rule p-md">
<h2 className="font-serif text-subheading">{pending?"Assertion confirmation uncertain":draft.journal.status==="confirmed"?"Owner assertion recorded":"Assertion rejected"}</h2>
<p className="mt-xs break-words">{draft.journal.label}</p>
<p className="mt-xs break-words text-control">Operation {draft.journal.request.operationKey} · {draft.journal.request.command.sourceRef} · observed {draft.journal.request.command.observedAt}</p>
<p className="mt-xs break-words text-control">{JSON.stringify(draft.journal.request.command.facts)}</p>{pending&&<PressButton className="mt-sm" disabled={busy||blocked||!workspace.canAssertFacts} onClick={()=>void assertFacts()}>Retry exact saved assertion</PressButton>}{draft.journal.status==="rejected"&&<PressButton className="mt-sm" disabled={busy||blocked} onClick={()=>{if(busyRef.current||blocked)return;try{if(draftRef.current?.journal){const retained=clearAdviceJournal(draftRef.current.journal);if(retained){const snapshot=readAdviceDraftSnapshot(retained.scope);draftRef.current=snapshot.draft;draftRawRef.current=snapshot.raw;setDraft(snapshot.draft);resetAdvice();}else setBlocked(true);}}catch{setBlocked(true);setError("Recovery storage changed. Saved bytes remain untouched; retry recovery before editing.");}}}>Clear rejected assertion</PressButton>}</section>}
 {workspace.canAssertFacts&&draft&&!pending&&<ActionIsland title="Record a dated owner assertion" label="Add sourced wine facts" dirty={blocked} blockedMessage="Retain the exact assertion until its outcome is confirmed.">
<div className="space-y-sm">
<p>Assertions are immutable. They describe your source and observation, not universal certainty.</p>
<p>{selected?wineLabel(selected):"Select an in-stock wine above first."}</p>
<label className="block">Source type<select aria-label="Source type" className={INPUT} disabled={blocked||busy} value={draft.assertion.sourceKind} onChange={e=>changeAssertion({sourceKind:e.target.value as AdviceDraft["assertion"]["sourceKind"]})}>
<option value="owner_label">Owner label</option>
<option value="owner_tasting">Owner tasting</option>
<option value="producer_document">Producer document</option>
</select>
</label>{([ ["sourceRef","Source reference",1000],["observedAt","Observed at (ISO date and timezone)",50],["grapes","Grapes, separated by commas",2000] ] as const).map(([field,label,max])=>
<label key={field} className="block">{label}<input aria-label={label} className={INPUT} maxLength={max} value={draft.assertion[field]} disabled={blocked||busy} onChange={e=>changeAssertion({[field]:e.target.value})}/>
</label>)}{([ ["style",["red","white","rose","sparkling","fortified"]],["sweetness",["dry","off_dry","sweet"]],["body",["light","medium","full"]] ] as const).map(([field,values])=>
<label key={field} className="block">{field}<select aria-label={field} className={INPUT} value={draft.assertion[field]} disabled={blocked||busy} onChange={e=>changeAssertion({[field]:e.target.value})}>
<option value="">Unknown</option>{values.map(v=>
<option key={v} value={v}>{v.replaceAll("_"," ")}</option>)}</select>
</label>)}<label className="flex min-h-11 gap-sm items-start">
<input type="checkbox" className="mt-xs size-5 shrink-0" checked={assertConsent} disabled={blocked||busy} onChange={e=>setAssertConsent(e.target.checked)}/>
<span>I have the right to provide this source and consent to permanently recording this owner assertion.</span>
</label>
<label className="block">Type ASSERT to confirm<input aria-label="Type ASSERT to confirm" className={INPUT} value={assertWord} maxLength={6} disabled={blocked||busy} onChange={e=>setAssertWord(e.target.value)}/>
</label>
<PressButton disabled={blocked||busy||!selected||!assertConsent||assertWord!=="ASSERT"} onClick={()=>void assertFacts()}>Record sourced assertion</PressButton>
</div>
</ActionIsland>}
 </div>;
}

"use client";
import { useCallback,useEffect,useLayoutEffect,useRef,useState } from "react";
import { useRouter } from "next/navigation";
import { PressButton,SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { adviceResultSchema,type AdviceWorkspace,type AdviceCandidate,type AdviceRequest,assertionRequestSchema,sameAdviceScope,adviceQuery,type AdviceScope } from "@/domains/pilot/advice/contract";
import { readAdviceDraftSnapshot,saveAdviceDraft,beginAdviceJournal,settleAdviceJournal,clearAdviceJournal,adviceStorageKey,adviceStorage,retryHeldAdviceDraft,openAdviceDraft,sameAdviceJournalIdentity,draftFacts,emptyAssertion,type AdviceDraft } from "@/domains/pilot/advice/recovery";
import { availableCandidates, searchStock, selectedCandidates, shortlistContext, consentBinding, SHORTLIST_LIMIT, hasTooManyFacts, type EvidenceFilter } from "./shortlist";
import { settleAdviceConflict, replaceUnreadable, unreadableSaved, type ConflictChoice } from "@/domains/pilot/advice/conflict";
import { localTimeProblem } from "@/lib/pilot/local-datetime";
import { heldQuestion, OwnHeldWork, OtherHeldWork, type HeldQuestion } from "./held-work";
import { DiscoveryRefusedError,loadDiscovery,requestAdvice,recheckWine,submitAssertion } from "./discovery-api";
import type { z } from "zod";
import { venueTimeInSentence } from "../today/venue-time";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { wineLabel, tooManyFactsWords, notedTimeProblem } from "./discovery-words";
import { StockList } from "./stock-list";
import { useStockRefresh } from "./use-stock-refresh";
import { AdvicePanel, AdviceResult } from "./advice-panel";
import { FactsOutcome, FactsForm, CONFIRM_WORD } from "./wine-facts-panel";
const OUT_OF_DATE="Something changed in Ask Terroir or Today, but stock couldn't be read again. The numbers here may be out of date. Refresh stock to try again.";
const UNRETAINED="Changes in this tab couldn't be saved in this browser. Check again once it can save. If another tab has newer saved work, it is not replaced until you choose which version to keep. Keep this tab open until then.";
const UNCHECKED="Saved work couldn't be checked. Nothing saved was changed, and unsaved edits stay in this tab. Make sure you're signed in to the same account and this browser can save, then try again.";
const NOT_REPLACED="Nothing was replaced. The saved version changed, or this browser couldn't save. Check what is saved now, then choose again.";
function hasDraftWork(d:AdviceDraft){return Boolean(d.journal||d.query||d.selectedPackageIds?.length||d.assertion.packageId||d.assertion.sourceRef||d.assertion.observedAt||d.assertion.grapes||d.assertion.style||d.assertion.sweetness||d.assertion.body);}
function storedRaw(d:AdviceDraft):string|null|undefined {try{return adviceStorage()?.getItem(adviceStorageKey(d.scope));}catch{return undefined;}}
export function DiscoveryClient({selectionQuery=""}:{selectionQuery?:string}){
 const router=useRouter();
 const [stockQuery,setStockQuery]=useState("");const [evidenceFilter,setEvidenceFilter]=useState<EvidenceFilter>("all");
 /** A notice about the choices holds only for the choices it was given for, however they change afterwards. */
 const [choiceNotice,setChoiceNotice]=useState<{words:string;ids:string}|null>(null);const [question,setQuestion]=useState<HeldQuestion|null>(null);
 const [consentedBinding,setConsentedBinding]=useState<string|null>(null);
 const heldDrafts=useRef(new Map<string,{draft:AdviceDraft;basisRaw:string|null|undefined}>());const [heldWords,setHeldWords]=useState("");/** Whose work this tab holds, and for which place. It is shown only beside stock loaded for exactly that person and place. */const [heldFor,setHeldFor]=useState<AdviceScope[]>([]);
 const noteHeld=useCallback(()=>setHeldFor([...heldDrafts.current.values()].map(h=>h.draft.scope)),[]);
 const holdDraft=useCallback((d:AdviceDraft,basisRaw:string|null|undefined)=>{const k=adviceStorageKey(d.scope);if(!heldDrafts.current.has(k))heldDrafts.current.set(k,{draft:d,basisRaw});noteHeld();},[noteHeld]);
 const releaseDraft=useCallback((d:AdviceDraft)=>{heldDrafts.current.delete(adviceStorageKey(d.scope));noteHeld();},[noteHeld]);
 const [revision,setRevision]=useState(0);const [loaded,setLoaded]=useState<{key:string;workspace:AdviceWorkspace}|null>(null);const [error,setError]=useState("");const [refused,setRefused]=useState(false);/** Whose stock the server said was too large to show, for one load. */const [tooLarge,setTooLarge]=useState<{key:string;scope:AdviceScope}|null>(null);const [draft,setDraft]=useState<AdviceDraft|null>(null);const draftRef=useRef<AdviceDraft|null>(null);const [blocked,setBlocked]=useState(false);const [consent,setConsent]=useState(false);const [assertConsent,setAssertConsent]=useState(false);const [assertWord,setAssertWord]=useState("");const [busy,setBusy]=useState(false);const busyRef=useRef(false);const generation=useRef(0);const [result,setResult]=useState<z.infer<typeof adviceResultSchema>|null>(null);const [availability,setAvailability]=useState<{packageId:string;destination:string;checkedAt:string}|null>(null);
 const draftRawRef=useRef<string|null|undefined>(undefined);const sessionEpoch=useRef(0);const selectionRef=useRef(selectionQuery);
 /** Places whose saved draft this page has already opened. Facts typed since then are the person's own, never inherited ones. */
 const opened=useRef(new Set<string>());
 const openDraft=useCallback((scope:AdviceDraft["scope"])=>{const k=adviceStorageKey(scope);const snapshot=opened.current.has(k)?readAdviceDraftSnapshot(scope):openAdviceDraft(scope);opened.current.add(k);return snapshot;},[]);
 useLayoutEffect(()=>{selectionRef.current=selectionQuery;},[selectionQuery]);
 const noticeRef=useRef<HTMLParagraphElement>(null);const [takenOff,setTakenOff]=useState(0);/** The wine the last notice says is gone, and that notice. */ const gone=useRef<{packageId:string;words:string}|null>(null);
 useEffect(()=>{if(takenOff>0)noticeRef.current?.focus();},[takenOff]);
 const invalidateGeneration=useCallback(()=>{generation.current++;},[]);
 const key=`${selectionQuery}:${revision}`;const workspace=loaded?.key===key?loaded.workspace:null;
 /** Who and where the server last confirmed. Null while it is asked, and after it refused. */
 const confirmed=workspace?.scope??(tooLarge?.key===key?tooLarge.scope:null);const ownHeld=heldFor.some(s=>confirmed!==null&&sameAdviceScope(s,confirmed));const otherHeld=heldFor.filter(s=>confirmed===null||!sameAdviceScope(s,confirmed));
 /** The stock can't be shown, so nothing that was typed beside it is either. */
 const failed=useCallback((e:unknown)=>{const isRefused=e instanceof DiscoveryRefusedError;setLoaded(null);setQuestion(null);setTooLarge(isRefused&&e.scope?{key,scope:e.scope}:null);setRefused(isRefused);setError(e instanceof Error?e.message:"Wines in stock can't load right now.");},[key]);
 function persist(next:AdviceDraft){const basis=draftRawRef.current;if(!saveAdviceDraft(next,adviceStorage(),draftRef.current??undefined)){draftRef.current=next;setDraft(next);holdDraft(next,basis);setBlocked(true);return false;}try{const snapshot=readAdviceDraftSnapshot(next.scope);const retained=snapshot.draft;if(next.journal?.status==="uncertain"&&!sameAdviceJournalIdentity(next.journal,retained.journal))throw new Error("journal_changed");draftRef.current=retained;draftRawRef.current=snapshot.raw;setDraft(retained);releaseDraft(retained);setBlocked(false);return true;}catch{draftRef.current=next;setDraft(next);holdDraft(next,basis);setBlocked(true);return false;}}
 useEffect(()=>{const changed=()=>{sessionEpoch.current++;draftRawRef.current=undefined;generation.current++;setLoaded(null);setTooLarge(null);setBlocked(false);setQuestion(null);setConsent(false);setAssertConsent(false);setAssertWord("");setAvailability(null);setResult(null);setRevision(v=>v+1);};window.addEventListener("terroir:session-changed",changed);return()=>window.removeEventListener("terroir:session-changed",changed);},[]);
 useEffect(()=>{const epoch=++generation.current;const controller=new AbortController();void Promise.resolve().then(()=>{if(epoch!==generation.current)return;setError("");setBlocked(false);setStockQuery("");setEvidenceFilter("all");setChoiceNotice(null);setQuestion(null);setHeldWords("");setConsent(false);setAssertConsent(false);setAssertWord("");setAvailability(null);setResult(null);setDraft(null);draftRef.current=null;draftRawRef.current=undefined;busyRef.current=false;setBusy(false);
   return loadDiscovery(selectionQuery,controller.signal);}).then(w=>{if(!w||epoch!==generation.current)return;setLoaded({key,workspace:w});const held=heldDrafts.current.get(adviceStorageKey(w.scope));if(held){draftRef.current=held.draft;setDraft(held.draft);setBlocked(true);return;}try{const snapshot=openDraft(w.scope);const d=snapshot.draft;draftRef.current=d;draftRawRef.current=snapshot.raw;setDraft(d);setBlocked(false);}catch{setBlocked(true);}}).catch(e=>{if(epoch===generation.current)failed(e);});return()=>{controller.abort();invalidateGeneration();};},[selectionQuery,key,invalidateGeneration,openDraft,failed]);
 useEffect(()=>{const guard=(e:Event)=>{if(heldDrafts.current.size>0)e.preventDefault();};window.addEventListener("terroir:workspace-navigation",guard);window.addEventListener("beforeunload",guard);return()=>{window.removeEventListener("terroir:workspace-navigation",guard);window.removeEventListener("beforeunload",guard);};},[]);
 const resetAdvice=useCallback(()=>{setConsent(false);setConsentedBinding(null);setAssertConsent(false);setAssertWord("");setResult(null);setAvailability(null);},[]);
 useEffect(()=>{if(!workspace)return;const changed=(event:StorageEvent)=>{
   if(event.key!==null&&event.key!==adviceStorageKey(workspace.scope))return;
   invalidateGeneration();resetAdvice();setQuestion(null);busyRef.current=false;setBusy(false);
   const old=draftRef.current;try{const snapshot=readAdviceDraftSnapshot(workspace.scope);const fresh=snapshot.draft;
     if(heldDrafts.current.has(adviceStorageKey(workspace.scope))||old&&hasDraftWork(old)&&(storedRaw(old)===null||old.journal?.status==="uncertain"&&!sameAdviceJournalIdentity(old.journal,fresh.journal))){if(old)holdDraft(old,draftRawRef.current);setBlocked(true);setError("This request changed in another tab. This tab keeps its own copy; check saved work again before sending.");return;}
     draftRef.current=fresh;draftRawRef.current=snapshot.raw;setDraft(fresh);setBlocked(false);
   }catch{if(old&&hasDraftWork(old))holdDraft(old,draftRawRef.current);setBlocked(true);}
 };window.addEventListener("storage",changed);return()=>window.removeEventListener("storage",changed);},[workspace,invalidateGeneration,resetAdvice,holdDraft]);
 function change(patch:Partial<AdviceDraft>){if(busyRef.current||blocked)return;const d=draftRef.current;if(d)persist({...d,...patch});if(patch.selectedPackageIds)setChoiceNotice(null);resetAdvice();}
 function toggleWine(c:AdviceCandidate){const d=draftRef.current;if(!d||blocked||busyRef.current)return;const ids=d.selectedPackageIds??[];const say=(words:string)=>setChoiceNotice({words,ids:JSON.stringify(ids)});
   if(!ids.includes(c.packageId)&&hasTooManyFacts(c)){say(tooManyFactsWords(c));return;}
   if(!ids.includes(c.packageId)&&ids.length>=SHORTLIST_LIMIT){say("Eight wines are chosen. Remove one before adding another.");return;}
   change({selectedPackageIds:ids.includes(c.packageId)?ids.filter(id=>id!==c.packageId):[...ids,c.packageId]});
 }
 /** The server refused, so the stock read before goes at once. Typed work stays saved in this browser. */
 function accessEnded(e:unknown){if(!(e instanceof DiscoveryRefusedError))return false;failed(e);resetAdvice();return true;}
 async function evaluate(){const d=draftRef.current;if(!workspace||!d||blocked||!consent||busyRef.current||workspace.providerStatus!=="configured")return;let request:AdviceRequest;try{
   const snapshot=readAdviceDraftSnapshot(workspace.scope);const fresh=snapshot.draft;if(d.journal?.status==="uncertain"&&!sameAdviceJournalIdentity(d.journal,fresh.journal)||hasDraftWork(d)&&storedRaw(d)===null){holdDraft(d,draftRawRef.current);setBlocked(true);resetAdvice();setError("Your saved request is missing or changed. Check saved work again before sending.");return;}if(JSON.stringify(fresh)!==JSON.stringify(d)){draftRef.current=fresh;draftRawRef.current=snapshot.raw;setDraft(fresh);resetAdvice();setError("Your saved request changed. Check the chosen wines and tick consent again.");return;}
   const shortlist=selectedCandidates(workspace.candidates,d.selectedPackageIds??[]);if(!shortlist?.length){resetAdvice();setError("Choose one to eight wines in stock before asking for advice.");return;}
   if(consentedBinding!==consentBinding(workspace.scope,d.task,d.query,shortlist)){resetAdvice();setError("The request or its wine facts changed. Check what will be shared and tick consent again.");return;}
   request={scope:workspace.scope,requestId:crypto.randomUUID(),task:d.task,query:d.query.trim(),consent:true,consentVersion:"wine-advice-private-v1",context:shortlistContext(shortlist)};
 }catch{if(hasDraftWork(d))holdDraft(d,undefined);setBlocked(true);resetAdvice();return;}const epoch=generation.current;busyRef.current=true;setBusy(true);setConsent(false);setResult(null);setError("");try{const r=await requestAdvice(request);if(epoch===generation.current)setResult(r);}catch(e){if(epoch===generation.current&&!accessEnded(e))setError(e instanceof Error?e.message:"Advice is unavailable right now.");}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 /** Saves held work that can be saved without a question, to its own account and place. Nothing of it is shown, and nobody the server names writes someone else's. */
 function saveHeld(who:AdviceScope|null,except?:AdviceScope){for(const {draft:held,basisRaw} of [...heldDrafts.current.values()])if(!(who&&who.actorUserId!==held.scope.actorUserId)&&!(except&&sameAdviceScope(held.scope,except))&&retryHeldAdviceDraft(held,basisRaw))releaseDraft(held);}
 async function retryStorage(){if(!workspace||busyRef.current)return;const epoch=++generation.current;resetAdvice();busyRef.current=true;setBusy(true);setError("");setHeldWords("");setQuestion(null);try{
   const freshWorkspace=await loadDiscovery(selectionQuery);if(epoch!==generation.current)return;if(!sameAdviceScope(freshWorkspace.scope,workspace.scope)){setRevision(v=>v+1);return;}
   saveHeld(workspace.scope,workspace.scope);const record=heldDrafts.current.get(adviceStorageKey(workspace.scope));const old=record?.draft??draftRef.current;let retained:AdviceDraft;
   const ask=(held:AdviceDraft|null)=>{setLoaded({key,workspace:freshWorkspace});setQuestion(heldQuestion(freshWorkspace.scope,held));setBlocked(true);};
   if(record||old?.journal?.status==="uncertain"){
     const recovered=old?retryHeldAdviceDraft(old,record?.basisRaw):null;if(!recovered){if(old)holdDraft(old,record?.basisRaw);ask(old);return;}retained=recovered;
   }else if(unreadableSaved(workspace.scope)!==null){ask(null);return;}
   else retained=openDraft(workspace.scope).draft;
   const snapshot=readAdviceDraftSnapshot(retained.scope);if(JSON.stringify(snapshot.draft)!==JSON.stringify(retained))throw new Error("Recovery changed again");draftRef.current=retained;draftRawRef.current=snapshot.raw;setDraft(retained);releaseDraft(retained);setLoaded({key,workspace:freshWorkspace});setBlocked(false);
 }catch(e){if(epoch===generation.current){if(e instanceof DiscoveryRefusedError)failed(e);else{setBlocked(true);setError(UNCHECKED);}}}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 /** Checks held work while stock isn't shown, so a failed load never keeps the person here. The server is asked again first, and only the person it names now is asked about their own. */
 async function checkHeld(){if(busyRef.current)return;const epoch=++generation.current;busyRef.current=true;setBusy(true);setQuestion(null);setHeldWords("");let who:AdviceScope|null=null;
   try{const w=await loadDiscovery(selectionQuery);if(epoch!==generation.current)return;saveHeld(w.scope);setRevision(v=>v+1);return;}
   catch(e){if(epoch!==generation.current)return;failed(e);who=e instanceof DiscoveryRefusedError?e.scope:null;}
   finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}
   saveHeld(who);const own=who&&heldDrafts.current.get(adviceStorageKey(who));setQuestion(own?heldQuestion(own.draft.scope,own.draft):null);
   setHeldWords(own?"":heldDrafts.current.size?UNCHECKED:"Your work is saved in this browser. You can leave this page.");
 }
 /** Goes on with the version that was kept, once it is really saved. Without one, the question is asked again about what is saved now. */
 function settleHeld(kept:AdviceDraft|null,held:AdviceDraft|null,scope:AdviceScope){
   if(!kept){setQuestion(heldQuestion(scope,held));setHeldWords(NOT_REPLACED);return;}
   releaseDraft(kept);setQuestion(null);setHeldWords(workspace?"":"The version you chose is saved in this browser. You can leave this page.");
   if(workspace){draftRef.current=kept;draftRawRef.current=JSON.stringify(kept);setDraft(kept);setBlocked(false);setError("");resetAdvice();}
 }
 const mayAsk=(scope:AdviceScope)=>!busyRef.current&&confirmed!==null&&sameAdviceScope(scope,confirmed);
 function chooseVersion(choice:ConflictChoice){if(question?.kind!=="versions"||!mayAsk(question.conflict.held.scope))return;settleHeld(settleAdviceConflict(question.conflict,choice),question.conflict.held,question.conflict.held.scope);}
 function keepOwn(){if(question?.kind!=="unsaved"||question.unreadable===null||!mayAsk(question.draft.scope))return;settleHeld(replaceUnreadable(question.draft,question.unreadable),question.typed?question.draft:null,question.draft.scope);}
 function discardOwn(){if(question?.kind!=="unsaved"||!mayAsk(question.draft.scope))return;releaseDraft(question.draft);setQuestion(null);setHeldWords("");if(workspace)setRevision(v=>v+1);}
 function discardOther(){if(busyRef.current)return;for(const s of otherHeld)heldDrafts.current.delete(adviceStorageKey(s));noteHeld();setHeldWords("");}
 /** Stock that changed behind the screen. Advice and consent go only when the chosen wines or their facts did, and a stock check only when its counts did. */
 function applyFresh(fresh:AdviceWorkspace){if(!workspace)return;if(!sameAdviceScope(fresh.scope,workspace.scope)){setRevision(v=>v+1);return;}
   const ids=draftRef.current?.selectedPackageIds??[];const basis=(w:AdviceWorkspace)=>{const chosen=selectedCandidates(w.candidates,ids);return chosen&&consentBinding(w.scope,"pairing","",chosen);};
   if(basis(workspace)!==basis(fresh)){setConsent(false);setConsentedBinding(null);setResult(null);}
   const counts=(w:AdviceWorkspace,packageId:string)=>{const c=w.candidates.find(c=>c.packageId===packageId);return `${c?.sealedPackages}:${c?.openBottles}`;};
   setAvailability(a=>a&&counts(workspace,a.packageId)===counts(fresh,a.packageId)?a:null);
   setLoaded(l=>l?.key===key?{key,workspace:fresh}:l);const back=gone.current;const isBack=back!==null&&availableCandidates(fresh.candidates).some(c=>c.packageId===back.packageId);if(isBack)gone.current=null;
   setError(e=>e===OUT_OF_DATE||isBack&&e===back.words?"":e);
 }
 /** The counts a stock check just read replace the ones on the card, so an old number never stands beside a new time. */
 function recount(r:{packageId:string;sealedPackages:number;openBottles:number}){setLoaded(l=>l?.key===key?{key,workspace:{...l.workspace,candidates:l.workspace.candidates.map(c=>c.packageId===r.packageId?{...c,sealedPackages:r.sealedPackages,openBottles:r.openBottles}:c)}}:l);}
 /** A check found the wine gone: its card leaves the list, and the notice takes the focus the card's button had. */
 function takeOff(c:AdviceCandidate){
   setLoaded(l=>l?.key===key?{key,workspace:{...l.workspace,candidates:l.workspace.candidates.filter(w=>w.packageId!==c.packageId)}}:l);
   if(draftRef.current?.selectedPackageIds?.includes(c.packageId))resetAdvice();
   const words=`${wineLabel(c)} is no longer available, so it was taken off this list.`;gone.current={packageId:c.packageId,words};setTakenOff(n=>n+1);setError(words);
 }
 async function check(c:AdviceCandidate){if(!workspace||busyRef.current||blocked)return;const epoch=generation.current;busyRef.current=true;setBusy(true);setAvailability(null);setError("");try{const r=await recheckWine(workspace.scope,c.packageId);if(epoch===generation.current){if(r.available&&r.destination){recount(r);setAvailability({packageId:c.packageId,destination:r.destination,checkedAt:r.checkedAt});}else takeOff(c);}}catch(e){if(epoch===generation.current&&!accessEnded(e))setError(e instanceof Error?e.message:"Availability can't be checked right now.");}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 function changeAssertion(patch:Partial<AdviceDraft["assertion"]>){const d=draftRef.current;if(d)change({assertion:{...d.assertion,...patch}});}
 async function continueWine(c:AdviceCandidate){if(!workspace||busyRef.current||blocked)return;const epoch=generation.current;busyRef.current=true;setBusy(true);setError("");setAvailability(null);try{const r=await recheckWine(workspace.scope,c.packageId);if(epoch!==generation.current)return;if(!r.available||!r.destination){takeOff(c);return;}recount(r);if(requestWorkspaceNavigation(r.destination))router.push(r.destination);}catch(e){if(epoch===generation.current&&!accessEnded(e))setError(e instanceof Error?e.message:"Availability can't be checked right now.");}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 async function assertFacts(){const d=draftRef.current;if(!workspace||!d||blocked||busyRef.current||!workspace.canAssertFacts)return;const epoch=generation.current;const authEpoch=sessionEpoch.current;const selectedQuery=selectionQuery;let journal=d.journal?.status==="uncertain"?d.journal:null;
   if(!journal){if(!assertConsent||assertWord!==CONFIRM_WORD)return;const a=d.assertion;const open=localTimeProblem(a.observedAt);if(open){setError(notedTimeProblem(open));return;}const p=assertionRequestSchema.safeParse({scope:workspace.scope,operationKey:crypto.randomUUID(),command:{version:1,packageId:a.packageId,sourceKind:a.sourceKind,sourceRef:a.sourceRef,observedAt:a.observedAt,rights:"owner-provided",consent:true,facts:draftFacts(a)}});if(!p.success||Date.parse(p.data.command.observedAt)>Date.now()){setError("Add at least one fact, where it came from, and a date in the past.");return;}const c=availableCandidates(workspace.candidates).find(c=>c.packageId===a.packageId);if(!c){setError("Choose a wine in stock first.");return;}journal={request:p.data,label:wineLabel(c),status:"uncertain"};const frozen=beginAdviceJournal(d,journal);if(!frozen){holdDraft(d,undefined);setBlocked(true);setError("The wine facts were not sent because this browser couldn't keep a copy first. Check saved work again, then retry.");return;}draftRef.current=frozen;draftRawRef.current=JSON.stringify(frozen);setDraft(frozen);}
   const sendingDraft=draftRef.current;if(!sendingDraft||!sameAdviceJournalIdentity(journal,sendingDraft.journal)){setBlocked(true);return;}const sendingBasis=draftRawRef.current;busyRef.current=true;setBusy(true);setAssertConsent(false);setAssertWord("");setError("");const outcome=await submitAssertion(journal.request);const retained=settleAdviceJournal(journal,outcome);const saved=retained!==null&&sameAdviceJournalIdentity(journal,retained.journal);if(!saved)holdDraft(sendingDraft,sendingBasis);
   const sameSession=authEpoch===sessionEpoch.current&&selectionRef.current===selectedQuery;
   if(saved&&sameSession&&!heldDrafts.current.has(adviceStorageKey(journal.request.scope))&&draftRef.current&&sameAdviceScope(draftRef.current.scope,journal.request.scope)&&sameAdviceJournalIdentity(draftRef.current.journal,journal)){draftRef.current=retained;draftRawRef.current=JSON.stringify(retained);setDraft(retained);releaseDraft(retained);}
   if(epoch===generation.current){if(!saved)setBlocked(true);else{draftRef.current=retained;setDraft(retained);}busyRef.current=false;setBusy(false);if(outcome.status==="confirmed"&&saved)setRevision(v=>v+1);}
 }
 useStockRefresh({scope:loaded?.workspace.scope,shown:workspace?key:null,busy,isBusy:()=>busyRef.current,read:signal=>loadDiscovery(selectionQuery,signal),onFresh:applyFresh,reload:()=>setRevision(v=>v+1),
   onFailed:e=>{if(!accessEnded(e))setError(OUT_OF_DATE);}});
 useRetryOnReconnect(!workspace&&Boolean(error)&&!refused&&!heldFor.length,()=>setRevision(v=>v+1));
 const typedHere=workspace&&otherHeld.find(s=>s.actorUserId===workspace.scope.actorUserId);
 const heldWork=<>{otherHeld.length?<OtherHeldWork loaded={workspace!==null} busy={busy} onReturn={typedHere?()=>router.push(`/pilot/discovery${adviceQuery(typedHere)}`):null} onDiscard={discardOther}/>:null}
{heldWords&&<p role="status" className="mt-sm">{heldWords}</p>}{question&&<OwnHeldWork question={question} stock={workspace?availableCandidates(workspace.candidates):null} busy={busy} onChoose={chooseVersion} onKeep={keepOwn} onDiscard={discardOwn}/>}</>;
 if(!workspace)return <section aria-live="polite" className="rounded-card border border-rule bg-surface p-md shadow-card">
<p className="break-words">{error||"Loading wines in stock…"}</p>{error&&ownHeld&&<p className="mt-xs">{UNRETAINED}</p>}
{error&&heldFor.length?<PressButton className="mt-sm" disabled={busy} onClick={()=>void checkHeld()}>Check saved work again</PressButton>:null}{error&&heldWork}
{error&&<div className="mt-sm flex flex-wrap gap-sm"><PressButton onClick={()=>setRevision(v=>v+1)}>Try again</PressButton>{heldFor.length
  // Signing in here would take the held work with it, so it opens beside this tab.
  ?<a className={SECONDARY_LINK} href="/pilot" target="_blank" rel="noopener">Sign in in another tab</a>
  :<PressButton onClick={()=>{if(requestWorkspaceNavigation("/pilot"))router.push("/pilot");}}>Go to sign-in</PressButton>}</div>}</section>;
 const pending=draft?.journal?.status==="uncertain";
 const selectionIds=draft?.selectedPackageIds??[];const selectionNotice=choiceNotice?.ids===JSON.stringify(selectionIds)?choiceNotice.words:"";const shortlist=selectedCandidates(workspace.candidates,selectionIds);const stock=availableCandidates(workspace.candidates);const canFilter=workspace.providerStatus==="configured"||workspace.canAssertFacts;const {visible,nearest,hidden,search}=searchStock(workspace.candidates,stockQuery,canFilter?evidenceFilter:"all",draft?.task??"pairing");
 const selected=stock.find(c=>c.packageId===draft?.assertion.packageId);const recommended=result?.packageId?shortlist?.find(c=>c.packageId===result.packageId):null;
 const currentBinding=draft&&shortlist?.length?consentBinding(workspace.scope,draft.task,draft.query,shortlist):null;const hasConsent=consent&&currentBinding!==null&&consentedBinding===currentBinding;
 const adviceOn=workspace.providerStatus==="configured";
 // Facts, source and date belong to the wine they were typed for. Another wine starts empty.
 const chooseForFacts=(c:AdviceCandidate)=>{const a=draftRef.current?.assertion;if(a)change({assertion:{...(a.packageId===null||a.packageId===c.packageId?a:emptyAssertion()),packageId:c.packageId}});};
 const clearRejected=()=>{if(busyRef.current||blocked)return;try{if(draftRef.current?.journal){const retained=clearAdviceJournal(draftRef.current.journal,adviceStorage(),draftRef.current.assertion);if(retained){const snapshot=readAdviceDraftSnapshot(retained.scope);draftRef.current=snapshot.draft;draftRawRef.current=snapshot.raw;setDraft(snapshot.draft);resetAdvice();}else setBlocked(true);}}catch{setBlocked(true);setError("Saved work changed. Nothing was overwritten; check saved work again before editing.");}};
 const checkedAt=venueTimeInSentence(workspace.observedAt);
 const stockList=<StockList stock={stock} visible={visible} nearest={nearest} hidden={hidden} search={search} task={draft?.task??"pairing"} adviceOn={adviceOn} canFilter={canFilter} selectionIds={selectionIds} selectionNotice={selectionNotice} query={stockQuery} filter={evidenceFilter} busy={busy} blocked={blocked} destination={workspace.scope.venueId===null?"collection":"service"} availability={availability} canChooseForFacts={workspace.canAssertFacts&&!pending} onQuery={v=>{setStockQuery(v);resetAdvice();}} onFilter={v=>{setEvidenceFilter(v);resetAdvice();}} onRefresh={()=>setRevision(v=>v+1)} onToggle={toggleWine} onCheck={c=>void check(c)} onContinue={c=>void continueWine(c)} onChooseForFacts={chooseForFacts}/>;
 return <div className="space-y-md">
<p className="break-words text-control text-ink-soft"><span className="font-medium text-ink">{workspace.title}</span>{checkedAt?<span className="block">Stock as of {checkedAt}. Looking here doesn’t reserve a bottle.</span>:null}</p>
 {(blocked||heldFor.length>0)&&<section role="alert" className="rounded-card border border-rule bg-surface p-md shadow-card">
{ownHeld?<p>{UNRETAINED}</p>:blocked?<p>This browser&apos;s saved work can&apos;t be read. Nothing saved is changed or deleted. You can still look through stock, switch to another stock list or sign out, but new requests and wine facts are paused. Saved work may hold wine facts that were sent but never confirmed; restore it from a backup before trying again.</p>:null}
<PressButton disabled={busy} onClick={()=>void retryStorage()}>Check saved work again</PressButton>
{heldWork}
</section>}
 {adviceOn?<AdvicePanel draft={draft} shortlist={shortlist} selectionIds={selectionIds} hasConsent={hasConsent} busy={busy} blocked={blocked} onChange={change} onConsent={checked=>{setConsent(checked);setConsentedBinding(checked?currentBinding:null);}} onEvaluate={()=>void evaluate()}/>:null}
 {error&&<p ref={noticeRef} tabIndex={-1} role="alert" className="break-words focus-ring">{error}</p>}{result&&<AdviceResult result={result} recommended={recommended} chosen={shortlist??[]} stock={stock} query={draft?.query??""}/>}
 {stockList}
 {draft?.journal&&<FactsOutcome journal={draft.journal} busy={busy} blocked={blocked} canAssert={workspace.canAssertFacts} onRetry={()=>void assertFacts()} onClear={clearRejected}/>}
 {workspace.canAssertFacts&&draft&&!pending&&<FactsForm assertion={draft.assertion} selected={selected} busy={busy} blocked={blocked} consent={assertConsent} word={assertWord} onConsent={setAssertConsent} onWord={setAssertWord} onChange={changeAssertion} onSubmit={()=>void assertFacts()}/>}
 </div>;
}

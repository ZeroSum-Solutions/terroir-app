"use client";
import { useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState } from "react";
import { useRouter } from "next/navigation";
import { PressButton,SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { adviceResultSchema,type AdviceWorkspace,type AdviceCandidate,type AdviceRequest,assertionRequestSchema,sameAdviceScope,adviceQuery,type AdviceScope } from "@/domains/pilot/advice/contract";
import { readAdviceDraftSnapshot,saveAdviceDraft,beginAdviceJournal,settleAdviceJournal,clearAdviceJournal,adviceStorageKey,adviceStorage,retryHeldAdviceDraft,openAdviceDraft,sameAdviceJournalIdentity,draftFacts,emptyAssertion,type AdviceDraft } from "@/domains/pilot/advice/recovery";
import { availableCandidates, searchPreparedStock, selectedCandidates, selectedFromStock, shortlistContext, consentBinding, SHORTLIST_LIMIT, hasTooManyFacts, type EvidenceFilter } from "./shortlist";
import { settleAdviceConflict, replaceUnreadable, discardUnreadable, unreadableSaved, type ConflictChoice } from "@/domains/pilot/advice/conflict";
import { localTimeProblem } from "@/lib/pilot/local-datetime";
import { heldQuestion, emptyDraft, OwnHeldWork, OtherHeldWork, type HeldQuestion } from "./held-work";
import { AccessEndedError,CHOOSE_PLACE,DiscoveryRefusedError,loadDiscovery,requestAdvice,recheckWine,submitAssertion } from "./discovery-api";
import type { z } from "zod";
import { venueTimeInSentence } from "../today/venue-time";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { PROBLEM, plural, wineLabel, tooManyFactsWords, notedTimeProblem } from "./discovery-words";
import { StockList } from "./stock-list";
import { useStockRefresh } from "./use-stock-refresh";
import { AdvicePanel, AdviceResult } from "./advice-panel";
import { FactsOutcome, FactsForm, CONFIRM_WORD } from "./wine-facts-panel";
const OUT_OF_DATE="Something changed in Ask Terroir or Today, but stock couldn't be read again. The numbers here may be out of date. Refresh stock to try again.";
const UNRETAINED="Changes in this tab couldn't be saved in this browser. Check again once it can save. If another tab has newer saved work, it is not replaced until you choose which version to keep. Keep this tab open until then.";
const unchecked=(held:boolean)=>`Saved work couldn't be checked. Nothing saved was changed${held?", and unsaved edits stay in this tab":""}. Make sure you're signed in to the same account and this browser can save, then try again.`;
const NOT_REPLACED="Nothing was replaced. The saved version changed, or this browser couldn't save. Check what is saved now, then choose again.";
const EMPTY_CANDIDATES: AdviceCandidate[] = [];
const EMPTY_IDS: string[] = [];
/** The menu stays shut while this tab holds work, so nobody is sent there. */
const MENU_BLOCKED="Stock can't load without a place, and the menu can't open one while this tab has unsaved work. Discard that work here, or go back to the Discover page where it was typed.";
function hasDraftWork(d:AdviceDraft){return Boolean(d.journal||d.query||d.selectedPackageIds?.length||d.assertion.packageId||d.assertion.sourceRef||d.assertion.observedAt||d.assertion.grapes||d.assertion.style||d.assertion.sweetness||d.assertion.body);}
function storedRaw(d:AdviceDraft):string|null|undefined {try{return adviceStorage()?.getItem(adviceStorageKey(d.scope));}catch{return undefined;}}
/** The saved copy, when it already is this one. */
function savedAlready(d:AdviceDraft){try{const {draft,raw}=readAdviceDraftSnapshot(d.scope);return raw!==null&&JSON.stringify(draft)===JSON.stringify(d)?draft:null;}catch{return null;}}
export function DiscoveryClient({selectionQuery=""}:{selectionQuery?:string}){
 const router=useRouter();
 const [stockQuery,setStockQuery]=useState("");const [evidenceFilter,setEvidenceFilter]=useState<EvidenceFilter>("all");
 /** A notice about the choices holds only for the choices it was given for, however they change afterwards. */
 const [choiceNotice,setChoiceNotice]=useState<{words:string;ids:string}|null>(null);/** What the last check of saved work found, for one load. With a scope it is only for that person and place. */const [asked,setAsked]=useState<{key:string;scope:AdviceScope|null;question:HeldQuestion|null;words:string}|null>(null);
 const [adviceOpen,setAdviceOpen]=useState(false);/** The choices already had a problem when the request last opened by itself. */const [adviceProblemSeen,setAdviceProblemSeen]=useState(false);/** What the request under way is for. It counts only while busy. */const [doing,setDoing]=useState<"advice"|"facts"|"check">("check");/** The wine whose stock check failed, and the words said then. */const [failedCheck,setFailedCheck]=useState<{packageId:string;words:string}|null>(null);/** Counts each time a wine opened the facts form, so it opens again for the next one. Zero leaves it closed. */const [factsOpened,setFactsOpened]=useState(0);
 const [consentedBinding,setConsentedBinding]=useState<string|null>(null);
 const heldDrafts=useRef(new Map<string,{draft:AdviceDraft;basisRaw:string|null|undefined}>());/** Whose work this tab holds, and for which place. It is shown only beside stock loaded for exactly that person and place. */const [heldFor,setHeldFor]=useState<AdviceDraft[]>([]);
 const noteHeld=useCallback(()=>setHeldFor([...heldDrafts.current.values()].map(h=>h.draft)),[]);
 const holdDraft=useCallback((d:AdviceDraft,basisRaw:string|null|undefined)=>{const k=adviceStorageKey(d.scope);if(!heldDrafts.current.has(k))heldDrafts.current.set(k,{draft:d,basisRaw});noteHeld();},[noteHeld]);
 const releaseDraft=useCallback((d:AdviceDraft)=>{heldDrafts.current.delete(adviceStorageKey(d.scope));noteHeld();},[noteHeld]);
 const [revision,setRevision]=useState(0);const [loaded,setLoaded]=useState<{key:string;workspace:AdviceWorkspace}|null>(null);const [error,setError]=useState("");/** Why one load shows no stock, and whose it is when the server said it is only too large to show. */const [failure,setFailure]=useState<{key:string;words:string;refused:boolean;scope:AdviceScope|null}|null>(null);const [draft,setDraft]=useState<AdviceDraft|null>(null);const draftRef=useRef<AdviceDraft|null>(null);const [blocked,setBlocked]=useState(false);const [consent,setConsent]=useState(false);const [assertConsent,setAssertConsent]=useState(false);const [assertWord,setAssertWord]=useState("");const [busy,setBusy]=useState(false);const busyRef=useRef(false);const generation=useRef(0);const [result,setResult]=useState<z.infer<typeof adviceResultSchema>|null>(null);const [availability,setAvailability]=useState<{packageId:string;destination:string;checkedAt:string}|null>(null);
 const draftRawRef=useRef<string|null|undefined>(undefined);const sessionEpoch=useRef(0);/** How often access has ended here, and sends whose work the person discarded. */const refusals=useRef(0);const discarded=useRef(new Set<string>());/** How often the server has named who and where this is for the load on screen, and the check of saved work under way. */const answers=useRef(0);const checking=useRef<AbortController|null>(null);/** A refusal that a newer check overtook. It counts if that check can't be read either. */const overtaken=useRef<{refusal:AccessEndedError;here:(refused:boolean)=>boolean}|null>(null);
 /** Places whose saved draft this page has already opened. Facts typed since then are the person's own, never inherited ones. */
 const opened=useRef(new Set<string>());
 const openDraft=useCallback((scope:AdviceDraft["scope"])=>{const k=adviceStorageKey(scope);const snapshot=opened.current.has(k)?readAdviceDraftSnapshot(scope):openAdviceDraft(scope);opened.current.add(k);return snapshot;},[]);
 const noticeRef=useRef<HTMLParagraphElement>(null);const [takenOff,setTakenOff]=useState(0);/** The wine the last notice says is gone, and that notice. */ const gone=useRef<{packageId:string;words:string}|null>(null);
 useEffect(()=>{if(takenOff>0)noticeRef.current?.focus();},[takenOff]);
 const invalidateGeneration=useCallback(()=>{generation.current++;},[]);
 const key=`${selectionQuery}:${revision}`;const workspace=loaded?.key===key?loaded.workspace:null;
 const failed=!workspace&&failure?.key===key?failure:null;/** Who and where the server last confirmed. Null while it is asked, and after it refused. */
 const confirmed=workspace?.scope??failed?.scope??null;const ownHeld=heldFor.find(d=>confirmed!==null&&sameAdviceScope(d.scope,confirmed));const otherHeld=heldFor.filter(d=>d!==ownHeld);
 const now=useRef({key,selectionQuery,confirmed});useLayoutEffect(()=>{now.current={key,selectionQuery,confirmed};},[key,selectionQuery,confirmed]);
 const resetAdvice=useCallback(()=>{setConsent(false);setConsentedBinding(null);setAssertConsent(false);setAssertWord("");setResult(null);setAvailability(null);},[]);
 /** Takes everything typed or said beside the stock off the screen. What is held or saved stays as it is. */
 const clearScreen=useCallback(()=>{setError("");setAsked(null);setBlocked(false);setStockQuery("");setEvidenceFilter("all");setChoiceNotice(null);setAdviceOpen(false);setAdviceProblemSeen(false);setFailedCheck(null);resetAdvice();setDraft(null);draftRef.current=null;draftRawRef.current=undefined;gone.current=null;busyRef.current=false;setBusy(false);},[resetAdvice]);
 /** Shows why there is no stock. Answers still on their way were asked for before this, so they no longer count. */
 const fail=useCallback((e:unknown)=>{if(e instanceof AccessEndedError)refusals.current++;generation.current++;clearScreen();setLoaded(null);const refused=e instanceof DiscoveryRefusedError;const scope=refused?e.scope:null;if(scope)answers.current++;setFailure({key:now.current.key,words:e instanceof Error?e.message:"Wines in stock can't load right now.",refused,scope});},[clearScreen]);
 /** Starts over for whoever is here now. */
 const restart=useCallback(()=>{sessionEpoch.current++;generation.current++;clearScreen();setLoaded(null);setFailure(null);setRevision(v=>v+1);},[clearScreen]);
 /** For one request: whether the same sign-in and place are still here when it is answered, whatever happened to the draft. A refusal also needs that nothing newer was loaded since. */
 function stillHere(){const session=sessionEpoch.current;const seen=answers.current;return(refused=false)=>session===sessionEpoch.current&&selectionQuery===now.current.selectionQuery&&(!refused||key===now.current.key&&seen===answers.current);}
 /** The one rule for every request: once access has ended, nothing stays on screen. */
 function accessEnded(e:unknown,here:(refused:boolean)=>boolean){if(!(e instanceof AccessEndedError)||!here(true))return false;fail(e);return true;}
 function persist(next:AdviceDraft){const basis=draftRawRef.current;if(!saveAdviceDraft(next,adviceStorage(),draftRef.current??undefined)){draftRef.current=next;setDraft(next);holdDraft(next,basis);setBlocked(true);return false;}try{const snapshot=readAdviceDraftSnapshot(next.scope);const retained=snapshot.draft;if(next.journal?.status==="uncertain"&&!sameAdviceJournalIdentity(next.journal,retained.journal))throw new Error("journal_changed");draftRef.current=retained;draftRawRef.current=snapshot.raw;setDraft(retained);releaseDraft(retained);setBlocked(false);return true;}catch{draftRef.current=next;setDraft(next);holdDraft(next,basis);setBlocked(true);return false;}}
 useEffect(()=>{window.addEventListener("terroir:session-changed",restart);return()=>window.removeEventListener("terroir:session-changed",restart);},[restart]);
 useEffect(()=>{const epoch=++generation.current;const controller=new AbortController();void Promise.resolve().then(()=>{if(epoch!==generation.current)return;clearScreen();
   return loadDiscovery(selectionQuery,controller.signal);}).then(w=>{if(!w||epoch!==generation.current)return;answers.current++;setLoaded({key,workspace:w});const held=heldDrafts.current.get(adviceStorageKey(w.scope));if(held){draftRef.current=held.draft;setDraft(held.draft);setBlocked(true);return;}try{const snapshot=openDraft(w.scope);const d=snapshot.draft;draftRef.current=d;draftRawRef.current=snapshot.raw;setDraft(d);setBlocked(false);}catch{setBlocked(true);}}).catch(e=>{if(epoch===generation.current)fail(e);});return()=>{controller.abort();checking.current?.abort();invalidateGeneration();};},[selectionQuery,key,invalidateGeneration,openDraft,clearScreen,fail]);
 useEffect(()=>{const guard=(e:Event)=>{if(heldDrafts.current.size>0)e.preventDefault();};window.addEventListener("terroir:workspace-navigation",guard);window.addEventListener("beforeunload",guard);return()=>{window.removeEventListener("terroir:workspace-navigation",guard);window.removeEventListener("beforeunload",guard);};},[]);
 useEffect(()=>{if(!confirmed)return;const changed=(event:StorageEvent)=>{
   if(event.key!==null&&event.key!==adviceStorageKey(confirmed))return;
   setAsked(null);if(!workspace)return;invalidateGeneration();resetAdvice();busyRef.current=false;setBusy(false);
   const old=draftRef.current;try{const snapshot=readAdviceDraftSnapshot(workspace.scope);const fresh=snapshot.draft;
     if(heldDrafts.current.has(adviceStorageKey(workspace.scope))||old&&hasDraftWork(old)&&(storedRaw(old)===null||old.journal?.status==="uncertain"&&!sameAdviceJournalIdentity(old.journal,fresh.journal))){if(old)holdDraft(old,draftRawRef.current);setBlocked(true);setError("This request changed in another tab. This tab keeps its own copy; check saved work again before sending.");return;}
     draftRef.current=fresh;draftRawRef.current=snapshot.raw;setDraft(fresh);setBlocked(false);
   }catch{if(old&&hasDraftWork(old))holdDraft(old,draftRawRef.current);setBlocked(true);}
 };window.addEventListener("storage",changed);return()=>window.removeEventListener("storage",changed);},[confirmed,workspace,invalidateGeneration,resetAdvice,holdDraft]);
 function begin(what:"advice"|"facts"|"check"){busyRef.current=true;setBusy(true);setDoing(what);setFailedCheck(null);}
 function change(patch:Partial<AdviceDraft>){if(busyRef.current||blocked)return;const d=draftRef.current;if(d)persist({...d,...patch});if(patch.selectedPackageIds)setChoiceNotice(null);resetAdvice();}
 function toggleWine(c:AdviceCandidate){const d=draftRef.current;if(!d||blocked||busyRef.current)return;const ids=d.selectedPackageIds??[];const say=(words:string)=>setChoiceNotice({words,ids:JSON.stringify(ids)});
   if(!ids.includes(c.packageId)&&hasTooManyFacts(c)){say(tooManyFactsWords(c));return;}
   if(!ids.includes(c.packageId)&&ids.length>=SHORTLIST_LIMIT){say("Eight wines are chosen. Remove one before adding another.");return;}
   change({selectedPackageIds:ids.includes(c.packageId)?ids.filter(id=>id!==c.packageId):[...ids,c.packageId]});
 }
 async function evaluate(){const d=draftRef.current;if(!workspace||!d||blocked||!consent||busyRef.current||workspace.providerStatus!=="configured")return;let request:AdviceRequest;try{
   const snapshot=readAdviceDraftSnapshot(workspace.scope);const fresh=snapshot.draft;if(d.journal?.status==="uncertain"&&!sameAdviceJournalIdentity(d.journal,fresh.journal)||hasDraftWork(d)&&storedRaw(d)===null){holdDraft(d,draftRawRef.current);setBlocked(true);resetAdvice();setError("Your saved request is missing or changed. Check saved work again before sending.");return;}if(JSON.stringify(fresh)!==JSON.stringify(d)){draftRef.current=fresh;draftRawRef.current=snapshot.raw;setDraft(fresh);resetAdvice();setError("Your saved request changed. Check the chosen wines and tick consent again.");return;}
   const shortlist=selectedCandidates(workspace.candidates,d.selectedPackageIds??[]);if(!shortlist?.length){resetAdvice();setError("Choose one to eight wines in stock before asking for advice.");return;}
   if(consentedBinding!==consentBinding(workspace.scope,d.task,d.query,shortlist)){resetAdvice();setError("The request or its wine facts changed. Check what will be shared and tick consent again.");return;}
   request={scope:workspace.scope,requestId:crypto.randomUUID(),task:d.task,query:d.query.trim(),consent:true,consentVersion:"wine-advice-private-v1",context:shortlistContext(shortlist)};
 }catch{if(hasDraftWork(d))holdDraft(d,undefined);setBlocked(true);resetAdvice();return;}const epoch=generation.current;const here=stillHere();begin("advice");setConsent(false);setResult(null);setError("");try{const r=await requestAdvice(request);if(epoch===generation.current)setResult(r);}catch(e){if(!accessEnded(e,here)&&epoch===generation.current)setError(e instanceof Error?e.message:"Advice is unavailable right now.");}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 /** Asks the server again who and where this is, and only then looks at the work held for exactly that person and place. */
 async function checkSaved(){if(busyRef.current)return;const epoch=++generation.current;const here=stillHere();checking.current?.abort();const asking=new AbortController();checking.current=asking;resetAdvice();setError("");setAsked(null);begin("check");try{
   const fresh=await loadDiscovery(selectionQuery,asking.signal);if(epoch!==generation.current)return;if(confirmed&&!sameAdviceScope(fresh.scope,confirmed)){restart();return;}
   answers.current++;settle(fresh.scope,fresh);
 }catch(e){if(asking.signal.aborted){if(e instanceof AccessEndedError)overtaken.current={refusal:e,here};return;}if(!accessEnded(e,here)){if(epoch!==generation.current)return;if(workspace&&!(e instanceof DiscoveryRefusedError)){if(overtaken.current&&accessEnded(overtaken.current.refusal,overtaken.current.here))return;setError(unchecked(heldFor.length>0));return;}fail(e);}
   if(e instanceof DiscoveryRefusedError&&e.scope)settle(e.scope,null);else if(heldDrafts.current.size)setAsked({key,scope:null,question:null,words:unchecked(true)});
 }finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 /** Saves the work held for a person and place the server just named, or asks what to do with it. With `words`, a choice just failed, so it only asks again. */
 function settle(scope:AdviceScope,stock:AdviceWorkspace|null,words=""){
   const record=heldDrafts.current.get(adviceStorageKey(scope));const memory=draftRef.current;const old=record?.draft??(memory?.journal?.status==="uncertain"&&sameAdviceScope(memory.scope,scope)?memory:null);const unreadable=unreadableSaved(scope);let kept:AdviceDraft|null=null;
   if(old)kept=words?savedAlready(old):retryHeldAdviceDraft(old,record?.basisRaw);else if(!stock)return;else if(unreadable===null)try{kept=openDraft(scope).draft;}catch{/* Said below. */}
   if(kept){adopt(kept,stock);return;}
   if(old)holdDraft(old,record?.basisRaw);if(stock){if(old){draftRef.current=old;setDraft(old);}setLoaded({key,workspace:stock});setBlocked(true);}
   const question=old||unreadable!==null?heldQuestion(scope,old,record?.basisRaw):null;setAsked({key,scope,question,words:question?words:unchecked(false)});
 }
 /** Goes on with work that is really saved. */
 function adopt(kept:AdviceDraft,stock:AdviceWorkspace|null){releaseDraft(kept);
   if(!stock){setAsked({key,scope:kept.scope,question:null,words:`Your work for this place is saved in this browser. ${heldDrafts.current.size?"Other unsaved work is still in this tab.":"You can leave this page."}`});return;}
   setAsked(null);setError("");resetAdvice();setLoaded({key,workspace:stock});draftRef.current=kept;draftRawRef.current=storedRaw(kept);setDraft(kept);setBlocked(false);
 }
 const shown=asked?.key===key&&(asked.scope===null||confirmed!==null&&sameAdviceScope(asked.scope,confirmed))?asked:null;
 function answered(kept:AdviceDraft|null){if(!confirmed)return;if(kept){adopt(kept,workspace);return;}
   // What this tab last read no longer says what may be replaced, so only the person's next choice does.
   const record=heldDrafts.current.get(adviceStorageKey(confirmed));if(record)record.basisRaw=undefined;settle(confirmed,workspace,NOT_REPLACED);}
 function chooseVersion(choice:ConflictChoice){if(shown?.question?.kind==="versions"&&!busyRef.current)answered(settleAdviceConflict(shown.question.conflict,choice));}
 function keepOwn(){const q=shown?.question;if(q?.kind!=="unsaved"||!confirmed||busyRef.current)return;const d=q.draft??emptyDraft(confirmed);
   answered(q.unreadable!==null?replaceUnreadable(d,q.unreadable):retryHeldAdviceDraft(d,storedRaw(d)===null?null:heldDrafts.current.get(adviceStorageKey(d.scope))?.basisRaw));}
 function discardSaved(){const q=shown?.question;if(q?.kind!=="unsaved"||q.unreadable===null||!confirmed||busyRef.current)return;
   if(discardUnreadable(confirmed,q.unreadable)){const record=heldDrafts.current.get(adviceStorageKey(confirmed));if(record)record.basisRaw=null;settle(confirmed,workspace);}else answered(null);}
 function discard(drafts:AdviceDraft[]){if(busyRef.current)return;for(const d of drafts){if(d.journal)discarded.current.add(d.journal.request.operationKey);heldDrafts.current.delete(adviceStorageKey(d.scope));}noteHeld();setAsked(null);}
 /** Stock that changed behind the screen. Advice and consent go only when the chosen wines or their facts did, and a stock check only when its counts did. */
 function applyFresh(fresh:AdviceWorkspace){if(!workspace)return;if(!sameAdviceScope(fresh.scope,workspace.scope)){restart();return;}answers.current++;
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
 /** Said on the wine itself, where the person is looking. */
 function checkFailed(c:AdviceCandidate,e:unknown){const words=e instanceof Error?e.message:"Availability can't be checked right now.";setFailedCheck({packageId:c.packageId,words});setError(words);}
 /** A search or filter change makes an old failure about a list that is gone. Any other notice stays. */
function dropFailedCheck(){if(!failedCheck)return;const words=failedCheck.words;setFailedCheck(null);setError(e=>e===words?"":e);}
async function check(c:AdviceCandidate){if(!workspace||busyRef.current||blocked)return;const epoch=generation.current;const here=stillHere();begin("check");setAvailability(null);setError("");try{const r=await recheckWine(workspace.scope,c.packageId);if(epoch===generation.current){if(r.available&&r.destination){recount(r);setAvailability({packageId:c.packageId,destination:r.destination,checkedAt:r.checkedAt});}else takeOff(c);}}catch(e){if(!accessEnded(e,here)&&epoch===generation.current)checkFailed(c,e);}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 function changeAssertion(patch:Partial<AdviceDraft["assertion"]>){const d=draftRef.current;if(d)change({assertion:{...d.assertion,...patch}});}
 async function continueWine(c:AdviceCandidate){if(!workspace||busyRef.current||blocked)return;const epoch=generation.current;const here=stillHere();begin("check");setError("");setAvailability(null);try{const r=await recheckWine(workspace.scope,c.packageId);if(epoch!==generation.current)return;if(!r.available||!r.destination){takeOff(c);return;}recount(r);if(requestWorkspaceNavigation(r.destination))router.push(r.destination);}catch(e){if(!accessEnded(e,here)&&epoch===generation.current)checkFailed(c,e);}finally{if(epoch===generation.current){busyRef.current=false;setBusy(false);}}}
 async function assertFacts(){const d=draftRef.current;if(!workspace||!d||blocked||busyRef.current||!workspace.canAssertFacts)return;const epoch=generation.current;const here=stillHere();const ended=refusals.current;let journal=d.journal?.status==="uncertain"?d.journal:null;
   if(!journal){if(!assertConsent||assertWord!==CONFIRM_WORD)return;const a=d.assertion;const open=localTimeProblem(a.observedAt);if(open){setError(notedTimeProblem(open));return;}const p=assertionRequestSchema.safeParse({scope:workspace.scope,operationKey:crypto.randomUUID(),command:{version:1,packageId:a.packageId,sourceKind:a.sourceKind,sourceRef:a.sourceRef,observedAt:a.observedAt,rights:"owner-provided",consent:true,facts:draftFacts(a)}});if(!p.success||Date.parse(p.data.command.observedAt)>Date.now()){setError("Add at least one fact, where it came from, and a date in the past.");return;}const c=availableCandidates(workspace.candidates).find(c=>c.packageId===a.packageId);if(!c){setError("Choose a wine in stock first.");return;}journal={request:p.data,label:wineLabel(c),status:"uncertain"};const frozen=beginAdviceJournal(d,journal);if(!frozen){holdDraft(d,undefined);setBlocked(true);setError("The wine facts were not sent because this browser couldn't keep a copy first. Check saved work again, then retry.");return;}draftRef.current=frozen;draftRawRef.current=JSON.stringify(frozen);setDraft(frozen);}
   const sendingDraft=draftRef.current;if(!sendingDraft||!sameAdviceJournalIdentity(journal,sendingDraft.journal)){setBlocked(true);return;}const sendingBasis=draftRawRef.current;begin("facts");setAssertConsent(false);setAssertWord("");setError("");discarded.current.delete(journal.request.operationKey);const outcome=await submitAssertion(journal.request);const place=journal.request.scope;const named=now.current.confirmed;
   // Once access has ended, an answer is written only after the server names this person and place again. The send stays recorded as unanswered.
   const denied="ended" in outcome?outcome.ended:undefined;const mayWrite=!denied&&(ended===refusals.current||named!==null&&sameAdviceScope(named,place));let retained:AdviceDraft|null=null;if(mayWrite)retained=settleAdviceJournal(journal,outcome);else try{retained=readAdviceDraftSnapshot(place).draft;}catch{/* Held below. */}
   const saved=retained!==null&&sameAdviceJournalIdentity(journal,retained.journal);if(!saved&&!discarded.current.has(journal.request.operationKey))holdDraft(sendingDraft,sendingBasis);if(accessEnded(denied,here)||!mayWrite)return;
   if(saved&&here()&&!heldDrafts.current.has(adviceStorageKey(place))&&draftRef.current&&sameAdviceScope(draftRef.current.scope,place)&&sameAdviceJournalIdentity(draftRef.current.journal,journal)){draftRef.current=retained;draftRawRef.current=JSON.stringify(retained);setDraft(retained);releaseDraft(retained!);}
   if(epoch===generation.current){if(!saved)setBlocked(true);else{draftRef.current=retained;setDraft(retained);}busyRef.current=false;setBusy(false);if(outcome.status==="confirmed"&&saved)setRevision(v=>v+1);}
 }
 useStockRefresh({scope:loaded?.workspace.scope,shown:workspace?key:null,busy,isBusy:()=>busyRef.current,read:signal=>loadDiscovery(selectionQuery,signal),onFresh:applyFresh,reload:()=>{if(!failed?.refused)setRevision(v=>v+1);},
   onFailed:e=>{if(e instanceof DiscoveryRefusedError)fail(e);else setError(OUT_OF_DATE);}});
 useRetryOnReconnect(failed!==null&&!failed.refused&&!heldFor.length,()=>setRevision(v=>v+1));
 const rawCandidates = workspace?.candidates ?? EMPTY_CANDIDATES;
 const stock = useMemo(() => availableCandidates(rawCandidates), [rawCandidates]);
 const stockById = useMemo(() => new Map(stock.map((c) => [c.packageId, c])), [stock]);
 const selectionIds = draft?.selectedPackageIds ?? EMPTY_IDS;
 const shortlist = useMemo(() => selectedFromStock(stockById, selectionIds), [stockById, selectionIds]);
 const canFilter = Boolean(workspace && (workspace.providerStatus === "configured" || workspace.canAssertFacts));
 const activeFilter: EvidenceFilter = canFilter ? evidenceFilter : "all";
 const activeTask: AdviceRequest["task"] = draft?.task ?? "pairing";
 const { visible, nearest, hidden, search } = useMemo(
   () => searchPreparedStock(stock, stockQuery, activeFilter, activeTask),
   [stock, stockQuery, activeFilter, activeTask],
 );
 const wayBack=confirmed&&otherHeld.map(d=>d.scope).find(s=>s.actorUserId===confirmed.actorUserId&&s.actorId===confirmed.actorId&&adviceQuery(s)!==adviceQuery(confirmed));
 const heldWork=<>{(heldFor.length>0&&!confirmed||ownHeld||blocked)&&<PressButton className="mt-sm" disabled={busy} onClick={()=>void checkSaved()}>Check saved work again</PressButton>}
{otherHeld.length?<OtherHeldWork held={otherHeld} confirmed={confirmed!==null} busy={busy} onReturn={wayBack?()=>router.push(`/pilot/discovery${adviceQuery(wayBack)}`):null} onDiscard={()=>discard(otherHeld)}/>:null}
{shown?.words&&<p role="status" className="mt-sm">{shown.words}</p>}{shown?.question&&<OwnHeldWork question={shown.question} stock={workspace?stock:null} busy={busy} onChoose={chooseVersion} onKeep={keepOwn} onDiscard={()=>{if(ownHeld)discard([ownHeld]);if(workspace)setRevision(v=>v+1);}} onDiscardSaved={discardSaved}/>}</>;
 const pending=draft?.journal?.status==="uncertain";const factsShown=Boolean(workspace?.canAssertFacts&&draft&&!pending);
 // The form opens by itself only from a wine. Once it has left the screen (a save, a refresh), it comes back closed.
 if(factsOpened&&!factsShown)setFactsOpened(0);
 if(!workspace)return <section aria-live="polite" className="text-body-lg">
<p className="break-words">{failed?.words===CHOOSE_PLACE&&heldFor.length?MENU_BLOCKED:failed?.words??"Loading wines in stock…"}</p>{failed&&ownHeld&&<p className="mt-xs">{UNRETAINED}</p>}
{failed&&(heldFor.length>0||shown)?heldWork:null}
{failed&&<div className="mt-sm flex flex-wrap gap-sm"><PressButton onClick={()=>setRevision(v=>v+1)}>Try again</PressButton>{heldFor.length
  // Signing in here would take the held work with it, so it opens beside this tab.
  ?<a className={SECONDARY_LINK} href="/pilot" target="_blank" rel="noopener">Sign in in another tab</a>
  :<PressButton onClick={()=>{if(requestWorkspaceNavigation("/pilot"))router.push("/pilot");}}>Go to sign-in</PressButton>}</div>}</section>;
 const selectionNotice=choiceNotice?.ids===JSON.stringify(selectionIds)?choiceNotice.words:"";
 const selected=draft?.assertion.packageId?stockById.get(draft.assertion.packageId):undefined;const recommended=result?.packageId?shortlist?.find(c=>c.packageId===result.packageId):null;
 const currentBinding=draft&&shortlist?.length?consentBinding(workspace.scope,draft.task,draft.query,shortlist):null;const hasConsent=consent&&currentBinding!==null&&consentedBinding===currentBinding;
 const adviceOn=workspace.providerStatus==="configured";
 // Facts, source and date belong to the wine they were typed for. Another wine starts empty.
 const chooseForFacts=(c:AdviceCandidate)=>{const a=draftRef.current?.assertion;if(a)change({assertion:{...(a.packageId===null||a.packageId===c.packageId?a:emptyAssertion()),packageId:c.packageId}});setFactsOpened(n=>n+1);};
 const clearRejected=()=>{if(busyRef.current||blocked)return;try{if(draftRef.current?.journal){const retained=clearAdviceJournal(draftRef.current.journal,adviceStorage(),draftRef.current.assertion);if(retained){const snapshot=readAdviceDraftSnapshot(retained.scope);draftRef.current=snapshot.draft;draftRawRef.current=snapshot.raw;setDraft(snapshot.draft);resetAdvice();}else setBlocked(true);}}catch{setBlocked(true);setError("Saved work changed. Nothing was overwritten; check saved work again before editing.");}};
 const checkedAt=venueTimeInSentence(workspace.observedAt);
 // A chosen wine that can't be asked about is said beside the way to clear it, so the request opens by itself, once.
 const adviceProblem=adviceOn&&(shortlist===null||shortlist.some(hasTooManyFacts));
 if(adviceProblem!==adviceProblemSeen){setAdviceProblemSeen(adviceProblem);if(adviceProblem)setAdviceOpen(true);}
 const adviceShown=adviceOn&&adviceOpen;
 const adviceNote=adviceProblem?"check your wines":selectionIds.length?plural(selectionIds.length,"wine","wines"):draft?.query.trim()?"request kept":"";
 const unsettled=draft?.journal&&draft.journal.status!=="confirmed"?draft.journal.status:null;const sendingFacts=busy&&doing==="facts";
 const checkError=error&&failedCheck?.words===error&&[...visible,...nearest].some(c=>c.packageId===failedCheck.packageId)?failedCheck:null;
 return <div className="space-y-md">
 {(blocked||heldFor.length>0)&&<section role="alert" className={PROBLEM}>
{ownHeld?<p>{UNRETAINED}</p>:blocked?<p>This browser&apos;s saved work can&apos;t be read. Nothing saved is changed or deleted. You can still look through stock{heldFor.length?"":", switch to another stock list or sign out"}, but new requests and wine facts are paused. Saved work may hold wine facts that were sent but never confirmed; restore it from a backup before trying again.</p>:null}
{heldWork}
</section>}
 <StockList stock={stock} visible={visible} nearest={nearest} hidden={hidden} search={search} task={draft?.task??"pairing"} adviceOn={adviceOn} adviceOpen={adviceShown} adviceNote={adviceNote} venue={workspace.title} stockTime={checkedAt} onAdvice={()=>setAdviceOpen(open=>!open)} canFilter={canFilter} selectionIds={selectionIds} selectionNotice={selectionNotice} query={stockQuery} filter={evidenceFilter} busy={busy} blocked={blocked} destination={workspace.scope.venueId===null?"collection":"service"} availability={availability} checkError={checkError} canChooseForFacts={workspace.canAssertFacts&&!pending} onQuery={v=>{setStockQuery(v);dropFailedCheck();resetAdvice();}} onFilter={v=>{setEvidenceFilter(v);dropFailedCheck();resetAdvice();}} onRefresh={()=>setRevision(v=>v+1)} onToggle={toggleWine} onCheck={c=>void check(c)} onContinue={c=>void continueWine(c)} onChooseForFacts={chooseForFacts}>
 {adviceOn?<AdvicePanel open={adviceShown} search={stockQuery} draft={draft} shortlist={shortlist} selectionIds={selectionIds} hasConsent={hasConsent} busy={busy} asking={busy&&doing==="advice"} blocked={blocked} onChange={change} onConsent={checked=>{setConsent(checked);setConsentedBinding(checked?currentBinding:null);}} onEvaluate={()=>void evaluate()}/>:null}
 {error&&!checkError&&<p ref={noticeRef} tabIndex={-1} role="alert" className="mt-sm break-words rounded-md bg-risk-wash px-md py-sm text-risk-ink focus-ring">{error}</p>}{result&&<AdviceResult result={result} recommended={recommended} chosen={shortlist??[]} stock={stock} query={draft?.query??""}/>}
 {unsettled&&<a href="#discovery-facts-outcome" className="mt-xs inline-flex min-h-11 items-center rounded-sm font-medium underline underline-offset-4 focus-ring">{sendingFacts?"Sending wine facts…":unsettled==="uncertain"?"A save of wine facts got no clear answer":"A save of wine facts was refused"}</a>}
 </StockList>
 {draft?.journal&&<FactsOutcome journal={draft.journal} sending={sendingFacts} busy={busy} blocked={blocked} canAssert={workspace.canAssertFacts} onRetry={()=>void assertFacts()} onClear={clearRejected}/>}
 {factsShown&&draft&&<FactsForm key={factsOpened} startOpen={factsOpened>0} assertion={draft.assertion} selected={selected} busy={busy} blocked={blocked} consent={assertConsent} word={assertWord} onConsent={setAssertConsent} onWord={setAssertWord} onChange={changeAssertion} onSubmit={()=>void assertFacts()}/>}
 </div>;
}

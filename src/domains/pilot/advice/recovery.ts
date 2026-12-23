import { z } from "zod";
import { adviceScopeSchema, assertionRequestSchema, assertionReceiptSchema, matchesAssertion, sameAdviceScope, adviceId, wineFactsSchema, type AdviceScope } from "./contract";
import { readInstant } from "@/lib/pilot/local-datetime";
export const assertionDraftSchema = z.strictObject({ packageId:adviceId.nullable(),sourceKind:z.enum(["owner_label","owner_tasting","producer_document"]),sourceRef:z.string().max(1000),observedAt:z.string().max(50),grapes:z.string().max(2000),style:z.string().max(20),sweetness:z.string().max(20),body:z.string().max(20) });
export const adviceDraftSchema = z.strictObject({scope:adviceScopeSchema,query:z.string().max(500),task:z.enum(["pairing","occasion"]),assertion:assertionDraftSchema,
  // Older drafts have no explicit shortlist. Absence means no wines selected,
  // never an automatic first-eight selection; their assertion journal survives.
  selectedPackageIds:z.array(adviceId).max(8).refine(ids=>new Set(ids).size===ids.length).optional(),
  journal:z.strictObject({request:assertionRequestSchema,label:z.string().max(2000),status:z.enum(["uncertain","rejected","confirmed"]),receipt:assertionReceiptSchema.optional()}).nullable() }).superRefine((v,c) => {
    if(v.journal && (!sameAdviceScope(v.scope,v.journal.request.scope) || v.journal.status === "confirmed" && !matchesAssertion(v.journal.request,v.journal.receipt))) c.addIssue({code:"custom",message:"assertion_journal_mismatch"});
  });
export type AdviceDraft = z.infer<typeof adviceDraftSchema>;
export const emptyAssertion = () => ({packageId:null,sourceKind:"owner_label" as const,sourceRef:"",observedAt:"",grapes:"",style:"",sweetness:"",body:""});
export type AdviceStorage = Pick<Storage,"getItem"|"setItem">&Partial<Pick<Storage,"removeItem">>;
export function adviceStorage():AdviceStorage|null {try{return globalThis.localStorage;}catch{return null;}}
export function adviceStorageKey(scope:AdviceScope){return `terroir:advice:v1:${scope.actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId ?? "personal"}`;}
/** Read the draft and comparison bytes from the same storage observation. */
export function readAdviceDraftSnapshot(scope:AdviceScope,storage=adviceStorage()):{draft:AdviceDraft;raw:string|null} {
  if(!storage)throw new Error("storage_unavailable");const raw=storage.getItem(adviceStorageKey(scope));const draft=raw!==null?adviceDraftSchema.parse(JSON.parse(raw)):{scope,query:"",task:"pairing" as const,assertion:emptyAssertion(),journal:null};
  if(!sameAdviceScope(draft.scope,scope))throw new Error("draft_scope_mismatch");return {draft,raw};
}
export function readAdviceDraft(scope:AdviceScope,storage=adviceStorage()):AdviceDraft {return readAdviceDraftSnapshot(scope,storage).draft;}

export function writeDraft(value:AdviceDraft,storage:AdviceStorage|null):AdviceDraft|null {
  if(!storage)return null;try{const next=adviceDraftSchema.parse(value);const raw=JSON.stringify(next);const key=adviceStorageKey(next.scope);storage.setItem(key,raw);return storage.getItem(key)===raw?next:null;}catch{return null;}
}
export function sameAdviceJournalIdentity(a:AdviceDraft["journal"],b:AdviceDraft["journal"]):boolean {
  return a===null&&b===null||a!==null&&b!==null&&a.label===b.label&&JSON.stringify(a.request)===JSON.stringify(b.request);
}
/** Whether the form holds the source, date and facts that were sent, for whichever wine it now names. */
function hasSentFacts(form:AdviceDraft["assertion"],{command}:NonNullable<AdviceDraft["journal"]>["request"]):boolean {
  const facts=wineFactsSchema.safeParse(draftFacts(form));
  return facts.success&&form.sourceKind===command.sourceKind&&form.sourceRef.trim()===command.sourceRef&&readInstant(form.observedAt)===readInstant(command.observedAt)&&JSON.stringify(facts.data)===JSON.stringify(command.facts);
}
/** Whether the form still holds exactly the facts that were sent, with nothing edited since. */
function isSentAssertion(form:AdviceDraft["assertion"],request:NonNullable<AdviceDraft["journal"]>["request"]):boolean {
  return form.packageId===request.command.packageId&&hasSentFacts(form,request);
}
/**
 * Drafts from before each wine had its own facts can hold facts that were already sent, now under another wine.
 * Those facts go and the chosen wine stays. Refused facts were never saved, so they stay to be corrected, also for another wine.
 */
export function withoutInheritedFacts(draft:AdviceDraft):AdviceDraft {
  const {assertion:form,journal}=draft;if(journal?.status!=="confirmed"||!hasSentFacts(form,journal.request))return draft;
  const sameWine=form.packageId===journal.request.command.packageId;
  return {...draft,assertion:{...emptyAssertion(),packageId:sameWine?null:form.packageId}};
}
/** Reads a draft when its screen first opens, and saves it without inherited facts. If that can't be saved, the next edit finds out. */
export function openAdviceDraft(scope:AdviceScope,storage=adviceStorage()):{draft:AdviceDraft;raw:string|null} {
  const stored=readAdviceDraftSnapshot(scope,storage);const draft=withoutInheritedFacts(stored.draft);
  if(draft===stored.draft)return stored;
  const saved=writeDraft(draft,storage);return saved?{draft:saved,raw:JSON.stringify(saved)}:{draft,raw:stored.raw};
}
/** The facts as they are sent: a grape list instead of a line of text, and null for anything not known. */
export function draftFacts(form:AdviceDraft["assertion"]){return {grapes:form.grapes.split(",").map(g=>g.trim()).filter(Boolean),style:form.style||null,sweetness:form.sweetness||null,body:form.body||null};}
/** Facts that are saved leave the form, so they can't be saved again or for another wine. Edits made since stay. */
export function withJournal(draft:AdviceDraft,journal:AdviceDraft["journal"]):AdviceDraft {
  return {...draft,assertion:journal?.status==="confirmed"&&isSentAssertion(draft.assertion,journal.request)?emptyAssertion():draft.assertion,journal};
}
/** Whether the saved draft is this one with nothing but an answer to its send added. */
function onlyAnswered(current:AdviceDraft,before:AdviceDraft):boolean {
  return JSON.stringify({...current,journal:before.journal})===JSON.stringify(before)||JSON.stringify(current)===JSON.stringify(withJournal(before,current.journal));
}
/** Explicit retry restores missing bytes, never an unreadable or newer draft.
 * Web Storage read/compare/write is cooperative; readback must still match.
 */
export function retryHeldAdviceDraft(held:AdviceDraft,basisRaw:string|null|undefined,storage=adviceStorage()):AdviceDraft|null {
  if(!storage)return null;try{
    const next=adviceDraftSchema.parse(held);const key=adviceStorageKey(next.scope);const raw=storage.getItem(key);
    // Work that was saved and then cleared stays cleared, unless the person asks to save it. A send without an answer is put back, or its facts could be sent twice.
    if(raw===null)return basisRaw===null||next.journal?.status==="uncertain"?writeDraft(next,storage):null;
    const current=readAdviceDraft(next.scope,storage);
    if(!sameAdviceJournalIdentity(next.journal,current.journal))return null;
    // A late matching receipt may advance the journal without changing edits.
    if(onlyAnswered(current,next))return current;
    const answered=raw!==basisRaw;if(answered){
      if(typeof basisRaw!=="string")return null;
      const basis=adviceDraftSchema.parse(JSON.parse(basisRaw));
      // Only a matching late journal settlement may advance the saved basis.
      // Any newer unsent fields still refuse overwrite.
      if(!sameAdviceScope(basis.scope,next.scope)||!sameAdviceJournalIdentity(basis.journal,current.journal)||basis.journal?.status!=="uncertain"||current.journal?.status==="uncertain"||!onlyAnswered(current,basis))return null;
    }
    if(storage.getItem(key)!==raw)return null;
    return saveAdviceDraft(answered?withJournal(next,current.journal):next,storage,current)?readAdviceDraft(next.scope,storage):null;
  }catch{return null;}
}
/** Ordinary edits cannot replace a journal created or settled by another instance. */
export function saveAdviceDraft(value:AdviceDraft,storage=adviceStorage(),expected?:AdviceDraft):boolean {
  if(!storage)return false;try{const next=adviceDraftSchema.parse(value);const current=readAdviceDraft(next.scope,storage);
    if(expected&&JSON.stringify(current)!==JSON.stringify(expected))return false;
    if(current.journal?.status==="uncertain" && (JSON.stringify(current.journal.request)!==JSON.stringify(next.journal?.request)||current.journal.label!==next.journal?.label))return false;
    if(current.journal && next.journal && (JSON.stringify(current.journal.request)!==JSON.stringify(next.journal.request)||current.journal.label!==next.journal.label))return false;
    // Empty storage permits initial fixture/draft creation. Subsequent edits retain the fresh journal.
    const journal=storage.getItem(adviceStorageKey(next.scope))===null?next.journal:current.journal;
    return writeDraft({...next,journal},storage)!==null;
  }catch{return false;}
}
/** Freeze a new identity only against the exact journal the user reviewed. */
export function beginAdviceJournal(expected:AdviceDraft,journal:NonNullable<AdviceDraft["journal"]>,storage=adviceStorage()):AdviceDraft|null {
  try{const current=readAdviceDraft(expected.scope,storage);if(journal.status!=="uncertain"||current.journal?.status==="uncertain"||JSON.stringify(current)!==JSON.stringify(expected))return null;return writeDraft({...current,journal},storage);}catch{return null;}
}
/** A late response may settle only its current exact journal and preserves newer unsent edits. A receipt for the same send is proof it was saved, so it also replaces a refusal of a repeat. */
export function settleAdviceJournal(original:NonNullable<AdviceDraft["journal"]>,outcome:Pick<NonNullable<AdviceDraft["journal"]>,"status"|"receipt">,storage=adviceStorage()):AdviceDraft|null {
  try{if(!storage||storage.getItem(adviceStorageKey(original.request.scope))===null)return null;const current=readAdviceDraft(original.request.scope,storage);const proven=current.journal?.status==="rejected"&&outcome.status==="confirmed"&&matchesAssertion(original.request,outcome.receipt);if(!current.journal||current.journal.status!=="uncertain"&&!proven||current.journal.label!==original.label||JSON.stringify(current.journal.request)!==JSON.stringify(original.request))return current;return writeDraft(withJournal(current,{...current.journal,status:outcome.status,...(outcome.status==="confirmed"?{receipt:outcome.receipt}:{})}),storage);}catch{return null;}
}
/** Explicit dismissal never clears a newer instance's unresolved operation. It also empties the refused wine's facts when they are the ones the person is looking at, `seen`, and never another wine's or ones edited elsewhere. */
export function clearAdviceJournal(expected:NonNullable<AdviceDraft["journal"]>,storage=adviceStorage(),seen?:AdviceDraft["assertion"]):AdviceDraft|null {
  try{const current=readAdviceDraft(expected.request.scope,storage);if(expected.status==="uncertain"||JSON.stringify(current.journal)!==JSON.stringify(expected))return current;return writeDraft({...current,assertion:seen&&current.assertion.packageId===expected.request.command.packageId&&JSON.stringify(seen)===JSON.stringify(current.assertion)?emptyAssertion():current.assertion,journal:null},storage);}catch{return null;}
}

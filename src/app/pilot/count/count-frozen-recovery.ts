import {assertCountActiveFormToken,assertCountConflictToken,countConflictSnapshotCurrent,formForFrozenCountAttempt,observeCountActiveForm,readCountConflictSnapshot,type CountActiveFormSnapshot,type CountConflictSnapshot} from "@/domains/custody/count-attempt";
import {assertPhysicalSnapshot,assertPhysicalSnapshotToken,freezePhysicalValue,type PhysicalSnapshot,type RecoveryStorage} from "@/domains/custody/physical-recovery";
import {savingRoom} from "@/domains/custody/count-storage-room";
import {canonicalPhysicalRequest,physicalRequestSchema} from "@/domains/custody/physical-request";
import {countOutsideKey} from "./count-outside";
import {assertCountReviewToken,clearCountReviewsAgainst,countReviewSnapshotCurrent,type CountReviewSnapshot} from "./count-progress";

type Context=Readonly<{identity:string;generation:number}>;
export type FrozenCountPrestate=Readonly<{active:CountActiveFormSnapshot;review:CountReviewSnapshot;archive:CountConflictSnapshot;journal:PhysicalSnapshot;context:Context}>;
type Prepared=FrozenCountPrestate&Readonly<{restored:CountActiveFormSnapshot;intendedArchive:CountConflictSnapshot}>;
type Archived=Readonly<{prepared:Prepared;archive:CountConflictSnapshot}>;
type Cleared=Readonly<{archived:Archived;empty:CountReviewSnapshot}>;
const preparedTokens=new WeakSet<object>(),archivedTokens=new WeakSet<object>(),clearedTokens=new WeakSet<object>();

/** Pure capture of the tokens which produced this render. No storage observation here or at click time. */
export function captureFrozenCountPrestate(input:FrozenCountPrestate):FrozenCountPrestate{
 const {active,review,archive,journal,context}=input;
 assertCountActiveFormToken(active);assertCountReviewToken(active.form,review);assertPhysicalSnapshotToken(journal);
 const request=physicalRequestSchema.parse(journal.journal?.request);
 if(journal.channel!=="count"||request.action!=="count"||request.actorUserId!==active.form.actorUserId||JSON.stringify(request.scope)!==JSON.stringify(active.form.session.scope))throw new Error("count_journal_context_mismatch");
 if(context.identity!==[request.actorUserId,request.scope.actorId,request.scope.tenantId,request.scope.venueId].join(":"))throw new Error("count_recovery_context_mismatch");
 assertCountConflictToken(archive,active.form,request);
 const restoredForm=formForFrozenCountAttempt(active.form,request),restored=observeCountActiveForm(restoredForm,JSON.stringify(restoredForm));
 const raw=JSON.stringify({version:1,actorUserId:active.form.actorUserId,scope:active.form.session.scope,sessionId:active.form.session.sessionId,operationKey:request.operationKey,conflictingFormRaw:active.raw,frozenRequest:canonicalPhysicalRequest(request)});
 if(raw.length>512000)throw new Error("count_archive_oversized");
 const intendedArchive=readCountConflictSnapshot({getItem:()=>raw,setItem:()=>{},removeItem:()=>{}},active.form,request);
 const token=freezePhysicalValue({...input,context:{...context},restored,intendedArchive});preparedTokens.add(token);return token;
}
function generation(expected:Prepared,current:Context,guard:()=>boolean){
 if(guard()!==true||expected.context.identity!==current.identity||expected.context.generation!==current.generation)throw new Error("count_recovery_generation_changed");
}
function roomFor(storage:RecoveryStorage,{active:{form}}:Prepared,write:()=>void){savingRoom(storage,form.actorUserId,form.session.scope,write);}
function formCurrent(storage:RecoveryStorage,expected:Prepared){
 if(storage.getItem(expected.active.key)!==expected.active.raw)throw new Error("count_form_changed");
}
function archiveCurrent(storage:RecoveryStorage,token:CountConflictSnapshot){
 if(!countConflictSnapshotCurrent(storage,token,()=>true))throw new Error("count_archive_changed");
}
function archiveOriginal(storage:RecoveryStorage,expected:Prepared,current:Context,guard:()=>boolean):Archived{
 generation(expected,current,guard);
 // The original form is checked BEFORE even looking at current review/journal/archive records.
 formCurrent(storage,expected);assertPhysicalSnapshot(storage,expected.journal);
 if(!countReviewSnapshotCurrent(storage,expected.active.form,expected.review))throw new Error("review_record_changed");
 archiveCurrent(storage,expected.archive);
 if(expected.archive.raw!==null&&expected.archive.raw!==expected.intendedArchive.raw)throw new Error("count_conflict_archive_exists");
 if(expected.archive.raw===null){roomFor(storage,expected,()=>storage.setItem(expected.archive.key,expected.intendedArchive.raw!));if(storage.getItem(expected.archive.key)!==expected.intendedArchive.raw)throw new Error("count_conflict_archive_failed");}
 const result=Object.freeze({prepared:expected,archive:expected.intendedArchive});archivedTokens.add(result);return result;
}
function clearOriginalReviews(storage:RecoveryStorage,archived:Archived,current:Context,guard:()=>boolean):Cleared{
 if(!archivedTokens.has(archived))throw new Error("count_archive_phase_required");
 const expected=archived.prepared;generation(expected,current,guard);assertPhysicalSnapshot(storage,expected.journal);archiveCurrent(storage,archived.archive);
 formCurrent(storage,expected);
 const empty=clearCountReviewsAgainst(storage,expected.active.form,expected.review,()=>{generation(expected,current,guard);return true;});
 // The saved amounts outside the count belong to the newer numbers. Nothing says what the sent ones were entered against.
 const outside=countOutsideKey(expected.active.form);storage.removeItem(outside);if(storage.getItem(outside)!==null)throw new Error("count_outside_not_cleared");
 const result=Object.freeze({archived,empty});clearedTokens.add(result);return result;
}
function publishRestored(storage:RecoveryStorage,cleared:Cleared,current:Context,guard:()=>boolean){
 if(!clearedTokens.has(cleared)||!archivedTokens.has(cleared.archived)||Object.keys(cleared.empty.reviewed).length)throw new Error("count_clear_phase_required");
 const expected=cleared.archived.prepared;generation(expected,current,guard);assertPhysicalSnapshot(storage,expected.journal);archiveCurrent(storage,cleared.archived.archive);
 if(!countReviewSnapshotCurrent(storage,expected.active.form,cleared.empty))throw new Error("review_record_changed");
 formCurrent(storage,expected);roomFor(storage,expected,()=>storage.setItem(expected.restored.key,expected.restored.raw));
 if(storage.getItem(expected.restored.key)!==expected.restored.raw)throw new Error("count_form_readback_failed");
 return Object.freeze({active:expected.restored,review:cleared.empty,archive:cleared.archived.archive});
}
/** Only public mutation entry. Stages and their minted tokens cannot be skipped or mixed by a caller. */
export function recoverFrozenCount(storage:RecoveryStorage|null,input:FrozenCountPrestate,current:Context,guard:()=>boolean){
 // Obsolete mounted identities do not touch any recovery record, even on rejected input.
 if(guard()!==true)throw new Error("count_recovery_generation_changed");
 if(!preparedTokens.has(input))throw new Error("count_recovery_prestate_required");
 const expected=input as Prepared;generation(expected,current,guard);if(!storage)throw new Error("storage_unavailable");
 return publishRestored(storage,clearOriginalReviews(storage,archiveOriginal(storage,expected,current,guard),current,guard),current,guard);
}

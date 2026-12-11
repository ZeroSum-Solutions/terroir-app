import {canonicalPhysicalRequest,physicalRequestSchema,type PhysicalRequest} from "./physical-request";
import {countSessionCommandSchema} from "./count-session";
import {countFormKey,countFormSchema,countLotTargetKey,readCountFormSnapshot,type CountForm} from "./count-form";
import type {RecoveryStorage} from "./physical-recovery";
function whole(value:string|undefined){if(value===undefined||!/^\d{1,10}$/.test(value))throw new Error("invalid_count_target");const number=Number(value);if(!Number.isSafeInteger(number))throw new Error("invalid_count_target");return number;}
/** Rebuild ALL observations and expected cutoff fields, not merely session identity. */
export function countRequestFromForm(input:CountForm,operationKey:string):Extract<PhysicalRequest,{action:"count"}>{
 const form=countFormSchema.parse(input),scope=form.session.scope;
 if(Object.keys(form.openTargets).sort().join()!==form.session.bottles.map(b=>b.bottleId).sort().join()||Object.keys(form.sealedTargets).sort().join()!==form.session.lots.map(countLotTargetKey).sort().join())throw new Error("count_target_coverage_mismatch");
 const command=countSessionCommandSchema.parse({version:2,kind:"physical_count",...scope,operationKey,sessionId:form.session.sessionId,
  entries:form.session.bottles.map(b=>({bottleId:b.bottleId,lotId:b.lotId,wineId:b.wineId,capturedCapacityMl:b.capturedCapacityMl,expectedVersion:b.stateVersion,expectedRemainingMl:b.remainingMl,expectedStatus:"open",targetRemainingMl:whole(form.openTargets[b.bottleId]),note:null})),
  sealedEntries:form.session.lots.map(l=>({lotId:l.lotId,custodyLocationId:l.custodyLocationId,expectedPostingVersion:l.postingVersion,expectedPackages:l.packageCount,targetPackages:whole(form.sealedTargets[countLotTargetKey(l)]),note:null}))});
 const request=physicalRequestSchema.parse({version:1,actorUserId:form.actorUserId,scope,operationKey,action:"count",command});if(request.action!=="count")throw new Error("count_request_required");return request;
}
export function countRequestMatchesForm(form:CountForm|null,request:PhysicalRequest):boolean{try{return !!form&&request.action==="count"&&canonicalPhysicalRequest(countRequestFromForm(form,request.operationKey))===canonicalPhysicalRequest(request);}catch{return false;}}
/** Original expected snapshots must still match; only the reviewed target values may differ. */
export function formForFrozenCountAttempt(form:CountForm,request:PhysicalRequest):CountForm{
 if(request.action!=="count")throw new Error("count_attempt_required");
 const restored=countFormSchema.parse({...form,openTargets:Object.fromEntries(request.command.entries.map(e=>[e.bottleId,String(e.targetRemainingMl)])),sealedTargets:Object.fromEntries(request.command.sealedEntries.map(e=>[countLotTargetKey(e),String(e.targetPackages)]))});
 if(!countRequestMatchesForm(restored,request))throw new Error("count_cutoff_mismatch");return restored;
}
export function countConflictArchiveKey(form:CountForm,request:PhysicalRequest){return `${countFormKey(form.actorUserId,form.session.scope)}:conflict:${request.operationKey}`;}
export type CountConflictSnapshot=Readonly<{key:string;raw:string|null;binding:string;form:CountForm|null}>;
export type CountActiveFormSnapshot=Readonly<{form:CountForm;raw:string;key:string}>;
const archiveTokens=new WeakSet<object>(),activeTokens=new WeakSet<object>();
function immutable<T>(value:T):T{if(value&&typeof value==="object"){Object.values(value).forEach(immutable);Object.freeze(value);}return value;}
function archiveBinding(form:CountForm,request:PhysicalRequest){return countConflictArchiveKey(form,request)+JSON.stringify(form.session)+canonicalPhysicalRequest(request);}
function archiveToken(form:CountForm,request:PhysicalRequest,raw:string|null,saved:CountForm|null):CountConflictSnapshot{const token=immutable({key:countConflictArchiveKey(form,request),raw,binding:archiveBinding(form,request),form:saved});archiveTokens.add(token);return token;}
export function readCountConflictSnapshot(storage:RecoveryStorage|null,form:CountForm,request:PhysicalRequest):CountConflictSnapshot{
 if(!storage)throw new Error("storage_unavailable");const raw=storage.getItem(countConflictArchiveKey(form,request));if(raw===null)return archiveToken(form,request,null,null);if(raw.length>512000)throw new Error("count_archive_oversized");const archive=JSON.parse(raw) as Record<string,unknown>;
 if(archive.version!==1||archive.actorUserId!==form.actorUserId||JSON.stringify(archive.scope)!==JSON.stringify(form.session.scope)||archive.sessionId!==form.session.sessionId||archive.operationKey!==request.operationKey||archive.frozenRequest!==canonicalPhysicalRequest(request)||typeof archive.conflictingFormRaw!=="string")throw new Error("count_archive_mismatch");
 const saved=readCountFormSnapshot({getItem:()=>archive.conflictingFormRaw as string,setItem:()=>{},removeItem:()=>{}},form.actorUserId,form.session.scope).form;if(!saved||JSON.stringify(saved.session)!==JSON.stringify(form.session))throw new Error("count_archive_cutoff_mismatch");return archiveToken(form,request,raw,saved);
}
export function countConflictSnapshotCurrent(storage:RecoveryStorage|null,token:CountConflictSnapshot,guard:()=>boolean):boolean{
 if(guard()!==true)return false;return !!storage&&archiveTokens.has(token)&&storage.getItem(token.key)===token.raw;
}
/** Called only for the successful load or verified own write producing the displayed form. */
export function observeCountActiveForm(form:CountForm,raw:string):CountActiveFormSnapshot{
 const saved=readCountFormSnapshot({getItem:()=>raw,setItem:()=>{},removeItem:()=>{}},form.actorUserId,form.session.scope).form;
 if(!saved||JSON.stringify(saved)!==JSON.stringify(countFormSchema.parse(form)))throw new Error("count_form_binding_mismatch");
 const token=immutable({form:saved,raw,key:countFormKey(form.actorUserId,form.session.scope)});activeTokens.add(token);return token;
}
export function assertCountActiveFormToken(token:CountActiveFormSnapshot){if(!activeTokens.has(token))throw new Error("count_form_token_required");}
export function assertCountConflictToken(token:CountConflictSnapshot,form:CountForm,request:PhysicalRequest){
 if(!archiveTokens.has(token)||token.binding!==archiveBinding(form,request))throw new Error("count_archive_token_mismatch");
}
export function readCountConflictArchive(storage:RecoveryStorage|null,form:CountForm,request:PhysicalRequest):CountForm|null{return readCountConflictSnapshot(storage,form,request).form;}

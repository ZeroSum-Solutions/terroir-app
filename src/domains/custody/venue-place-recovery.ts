import {captureRetained,assertRetained,transformRetained,transformRetainedSync,type RetainedSnapshot} from "@/domains/custody/retained-snapshot";
import {z} from "zod";
import {custodyId,custodyScopeSchema,sameScope,type CustodyScope} from "./contract";
import {physicalBottleSchema} from "./physical-command";
import {venuePlaceRequestSchema,venuePlaceReceiptSchema,canonicalVenuePlaceRequest,matchesVenuePlaceReceipt,type VenuePlaceRequest,type VenuePlaceReceipt} from "./venue-place-contract";
export interface VenuePlaceStorage{getItem(key:string):string|null;setItem(key:string,value:string):void;removeItem?(key:string):void;}
export function venuePlaceStorage():VenuePlaceStorage|null{try{return typeof window==="undefined"?null:window.localStorage;}catch{return null;}}
const draftSchema=z.strictObject({mode:z.enum(["create","move"]),parentId:custodyId.nullable(),placeKind:z.enum(["room","bin"]),name:z.string().max(400),bottle:physicalBottleSchema.nullable(),packageId:custodyId.nullable(),sourcePlaceId:custodyId.nullable(),destinationPlaceId:custodyId.nullable(),reason:z.string().max(400)});
export type VenuePlaceDraft=z.infer<typeof draftSchema>;
export const emptyVenuePlaceDraft=():VenuePlaceDraft=>({mode:"create",parentId:null,placeKind:"room",name:"",bottle:null,packageId:null,sourcePlaceId:null,destinationPlaceId:null,reason:""});
const recoverySchema=z.strictObject({version:z.literal(1),actorUserId:custodyId,scope:custodyScopeSchema,draft:draftSchema,journal:z.strictObject({request:venuePlaceRequestSchema,requestSha256:z.string().regex(/^[0-9a-f]{64}$/),status:z.enum(["uncertain","confirmed","rejected"]),receipt:venuePlaceReceiptSchema.optional()}).nullable()}).superRefine((s,c)=>{const j=s.journal;if(j&&(j.request.actorUserId!==s.actorUserId||!sameScope(j.request.scope,s.scope)||j.status==="confirmed"&&!matchesVenuePlaceReceipt(j.request,j.receipt)))c.addIssue({code:"custom",message:"placement_recovery_mismatch"});if(s.draft.bottle&&(s.draft.bottle.tenantId!==s.scope.tenantId||s.draft.bottle.venueId!==s.scope.venueId))c.addIssue({code:"custom",message:"placement_draft_scope_mismatch"});});
export type VenuePlaceRecovery=z.infer<typeof recoverySchema>;
export function venuePlaceRecoveryKey(user:string,scope:CustodyScope){return`terroir:venue-places:v1:${user}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`;}
export function decodeVenuePlaceRecovery(raw:string|null,user:string,scope:CustodyScope):VenuePlaceRecovery {
 if(raw!==null&&(raw.length>1024*1024||new TextEncoder().encode(raw).length>1024*1024))throw new Error("placement_recovery_oversized");
 const value=recoverySchema.parse(raw===null?{version:1,actorUserId:user,scope,draft:emptyVenuePlaceDraft(),journal:null}:JSON.parse(raw));
 if(value.actorUserId!==user||!sameScope(value.scope,scope))throw new Error("placement_recovery_scope_mismatch");return value;
}
export function readVenuePlaceRecovery(user:string,scope:CustodyScope,storage=venuePlaceStorage()):VenuePlaceRecovery{if(!storage)throw new Error("placement_storage_unavailable");return decodeVenuePlaceRecovery(storage.getItem(venuePlaceRecoveryKey(user,scope)),user,scope);}
export async function venuePlaceSha256(value:string){const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");}
export async function verifiedVenuePlaceRecovery(user:string,scope:CustodyScope,storage=venuePlaceStorage()){return(await verifiedVenuePlaceSnapshot(user,scope,storage)).value;}
function write(value:VenuePlaceRecovery,storage:VenuePlaceStorage|null){if(!storage)return null;const parsed=recoverySchema.parse(value),key=venuePlaceRecoveryKey(value.actorUserId,value.scope),raw=JSON.stringify(parsed);storage.setItem(key,raw);return storage.getItem(key)===raw?parsed:null;}
function currentMatches(expected:VenuePlaceRecovery,storage:VenuePlaceStorage|null){return JSON.stringify(readVenuePlaceRecovery(expected.actorUserId,expected.scope,storage))===JSON.stringify(expected);}
export function saveVenuePlaceDraft(expected:VenuePlaceRecovery,draft:VenuePlaceDraft,storage=venuePlaceStorage()){try{return !expected.journal&&currentMatches(expected,storage)?write({...expected,draft},storage):null;}catch{return null;}}
export async function retainVenuePlace(expected:VenuePlaceRecovery,request:VenuePlaceRequest,storage=venuePlaceStorage()){try{const parsed=venuePlaceRequestSchema.parse(request),digest=await venuePlaceSha256(canonicalVenuePlaceRequest(parsed));if(expected.journal||!currentMatches(expected,storage)||parsed.actorUserId!==expected.actorUserId||!sameScope(parsed.scope,expected.scope))return null;
 const c=parsed.command,d=expected.draft;if(c.kind!==d.mode)return null;if(c.kind==="create"){if(c.parentId!==d.parentId||c.placeKind!==d.placeKind||c.name!==d.name)return null;}else if(!d.bottle||c.bottleId!==d.bottle.bottleId||c.lotId!==d.bottle.lotId||c.wineId!==d.bottle.wineId||c.capturedCapacityMl!==d.bottle.capturedCapacityMl||c.expectedVersion!==d.bottle.stateVersion||c.expectedRemainingMl!==d.bottle.remainingMl||c.expectedStatus!==d.bottle.status||c.packageId!==d.packageId||c.sourcePlaceId!==d.sourcePlaceId||c.destinationPlaceId!==d.destinationPlaceId||c.reason!==d.reason)return null;
 return write({...expected,journal:{request:parsed,requestSha256:digest,status:"uncertain"}},storage);}catch{return null;}}
export function settleVenuePlace(request:VenuePlaceRequest,outcome:{status:"uncertain"|"confirmed"|"rejected";receipt?:VenuePlaceReceipt},storage=venuePlaceStorage()){try{const current=readVenuePlaceRecovery(request.actorUserId,request.scope,storage);if(!current.journal||canonicalVenuePlaceRequest(current.journal.request)!==canonicalVenuePlaceRequest(request))return null;if(current.journal.status!=="uncertain")return current;return write({...current,journal:{...current.journal,...outcome}},storage);}catch{return null;}}
export function clearVenuePlace(expected:VenuePlaceRecovery,storage=venuePlaceStorage()){try{return expected.journal?.status!=="uncertain"&&currentMatches(expected,storage)?write({...expected,journal:null,draft:emptyVenuePlaceDraft()},storage):null;}catch{return null;}}
/** What this device keeps for a place change, as the stored text and whether it holds anything that stops pours: a change that wasn't cleared, whose digest isn't checked here, an unsent draft, or a record that can't be read. Null when storage can't be read. */
export function keptVenuePlace(user:string,scope:CustodyScope,storage=venuePlaceStorage()):{raw:string|null;held:boolean}|null{
 try{if(!storage)return null;const raw=storage.getItem(venuePlaceRecoveryKey(user,scope));try{const r=decodeVenuePlaceRecovery(raw,user,scope);return{raw,held:r.journal!==null||venuePlaceDraftDirty(r.draft)};}catch{return{raw,held:true};}}catch{return null;}
}
export type SetAsideResult="done"|"changed"|"failed";
/**
 * Clears exactly the stored text `expected`, also a change with no answer, which `clearVenuePlace` keeps. Text
 * stored since then is another tab's work and is left alone. A copy is kept beside it first: the change may have been
 * recorded, and only this text holds the key that proves it. Without that copy nothing is cleared.
 * With no text there is nothing to copy, so the page has to read again.
 */
export function setAsideVenuePlace(user:string,scope:CustodyScope,expected:string|null,storage=venuePlaceStorage()):SetAsideResult{
 const key=venuePlaceRecoveryKey(user,scope),copy=`${key}:set-aside:${crypto.randomUUID()}`;
 try{
  if(!storage)return"failed";if(expected===null||storage.getItem(key)!==expected)return"changed";
  storage.setItem(copy,expected);if(storage.getItem(copy)!==expected)throw new Error("placement_copy_refused");
  if(storage.getItem(key)!==expected)return"changed";
  if(write(decodeVenuePlaceRecovery(null,user,scope),storage))return"done";
 }catch{/* What was kept is still there. */}
 try{if(storage?.getItem(key)===expected)storage.removeItem?.(copy);}catch{/* The original is still there. */}
 return"failed";
}
export function venuePlaceDraftDirty(d:VenuePlaceDraft){return JSON.stringify(d)!==JSON.stringify(emptyVenuePlaceDraft());}

export type VenuePlaceSnapshot=RetainedSnapshot<VenuePlaceRecovery>;
export function captureVenuePlaceSnapshot(user:string,scope:CustodyScope,storage=venuePlaceStorage()):VenuePlaceSnapshot{return captureRetained(venuePlaceRecoveryKey(user,scope),raw=>decodeVenuePlaceRecovery(raw,user,scope),storage);}
export async function verifiedVenuePlaceSnapshot(user:string,scope:CustodyScope,storage=venuePlaceStorage()){const snapshot=captureVenuePlaceSnapshot(user,scope,storage);if(snapshot.value.journal&&await venuePlaceSha256(canonicalVenuePlaceRequest(snapshot.value.journal.request))!==snapshot.value.journal.requestSha256)throw new Error("retained_digest_mismatch");assertRetained(snapshot,storage);return snapshot;}
export function assertPendingVenuePlace(snapshot:VenuePlaceSnapshot,request:VenuePlaceRequest,body:string,storage=venuePlaceStorage()){assertRetained(snapshot,storage);const journal=snapshot.value.journal;if(!journal||journal.status!=="uncertain"||canonicalVenuePlaceRequest(journal.request)!==body||canonicalVenuePlaceRequest(request)!==body)throw new Error("retained_pending_changed");}
export async function beginVenuePlaceSnapshot(snapshot:VenuePlaceSnapshot,request:VenuePlaceRequest,isCurrent:()=>boolean,storage=venuePlaceStorage()){return transformRetained(snapshot,isolated=>retainVenuePlace(snapshot.value,request,isolated),storage,isCurrent);}
export function settleVenuePlaceSnapshot(snapshot:VenuePlaceSnapshot,request:VenuePlaceRequest,outcome:Parameters<typeof settleVenuePlace>[1],storage=venuePlaceStorage()){assertPendingVenuePlace(snapshot,request,canonicalVenuePlaceRequest(request),storage);return transformRetainedSync(snapshot,isolated=>settleVenuePlace(request,outcome,isolated),storage);}

import { z } from "zod";
import { custodyId,custodyScopeSchema,sameScope } from "@/domains/custody/contract";
import { posRequestSchema,posReceiptSchema,matchesPosReceipt,canonicalPosRequest,type PosRequest } from "./contract";
export const posDraftSchema=z.strictObject({packageId:custodyId.nullable(),sourceEventId:z.string().max(200),sourceRevision:z.string().max(100),quantityMl:z.string().max(5),financialStatus:z.enum(["sale","void","refund"]),occurredAt:z.string().max(50),sourceRef:z.string().max(200),observationId:custodyId.nullable(),physicalEventId:custodyId.nullable()});
export const posRecoverySchema=z.strictObject({actorUserId:custodyId,scope:custodyScopeSchema,draft:posDraftSchema,journal:z.strictObject({request:posRequestSchema,label:z.string().max(3000),status:z.enum(["uncertain","rejected","confirmed"]),receipt:posReceiptSchema.optional()}).nullable()}).superRefine((v,c)=>{if(v.journal&&(v.journal.request.actorUserId!==v.actorUserId||!sameScope(v.journal.request.scope,v.scope)||v.journal.status==="confirmed"&&!matchesPosReceipt(v.journal.request,v.journal.receipt)))c.addIssue({code:"custom",message:"pos_journal_mismatch"});});
export type PosRecovery=z.infer<typeof posRecoverySchema>;
export type PosStorage=Pick<Storage,"getItem"|"setItem">;
export function posStorage():PosStorage|null{try{return globalThis.localStorage;}catch{return null;}}
export function posKey(actorUserId:string,scope:PosRecovery["scope"]){return`terroir:pos:v1:${actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`;}
export function emptyPosDraft(){return{packageId:null,sourceEventId:"",sourceRevision:"",quantityMl:"",financialStatus:"sale" as const,occurredAt:"",sourceRef:"",observationId:null,physicalEventId:null};}
/** The record is there and can't be read, as opposed to storage that can't be used at all. */
export class PosRecordDamaged extends Error{constructor(){super("pos_record_damaged");this.name="PosRecordDamaged";}}
function parsePosRecovery(raw:string|null,actorUserId:string,scope:PosRecovery["scope"]):PosRecovery{let v:PosRecovery;try{v=raw!==null?posRecoverySchema.parse(JSON.parse(raw)):{actorUserId,scope,draft:emptyPosDraft(),journal:null};}catch{throw new PosRecordDamaged();}if(v.actorUserId!==actorUserId||!sameScope(v.scope,scope))throw new Error("pos_scope_mismatch");return v;}
export function readPosRecovery(actorUserId:string,scope:PosRecovery["scope"],storage=posStorage()):PosRecovery{if(!storage)throw new Error("storage_unavailable");return parsePosRecovery(storage.getItem(posKey(actorUserId,scope)),actorUserId,scope);}
function sameJournal(a:PosRecovery["journal"],b:PosRecovery["journal"]){return sameAttempt(a,b)&&(!a||!!b&&a.status===b.status&&JSON.stringify(a.receipt)===JSON.stringify(b.receipt));}
function sameAttempt(a:PosRecovery["journal"],b:PosRecovery["journal"]){return a===null&&b===null||!!a&&!!b&&canonicalPosRequest(a.request)===canonicalPosRequest(b.request)&&a.label===b.label;}
/** Null unless storage still holds exactly this at the end, so another tab's record is never taken for the one just written. */
function writePosRecovery(value:PosRecovery,storage:PosStorage|null){if(!storage)return null;const v=posRecoverySchema.parse(value);const key=posKey(v.actorUserId,v.scope);const raw=JSON.stringify(v);storage.setItem(key,raw);return storage.getItem(key)===raw&&JSON.stringify(readPosRecovery(v.actorUserId,v.scope,storage))===raw?v:null;}
function sameDraft(a:PosRecovery["draft"],b:PosRecovery["draft"]){return JSON.stringify(posDraftSchema.parse(a))===JSON.stringify(posDraftSchema.parse(b));}
export type SavedPosDraft={status:"saved";value:PosRecovery}|{status:"changed";stored:PosRecovery}|{status:"failed";/** What is stored couldn't be read, so it may hold a send. */unreadable?:true};
/** Saves an edit over the version this screen last read. Someone else's newer edit is handed back, never replaced.
 * The latest outcome of the same send is kept. Starting, settling and clearing are explicit transitions. */
export function savePosDraft(expected:PosRecovery,draft:PosRecovery["draft"],storage=posStorage()):SavedPosDraft{let stored:PosRecovery;try{stored=readPosRecovery(expected.actorUserId,expected.scope,storage);}catch{return{status:"failed",unreadable:true};}try{if(!sameAttempt(stored.journal,expected.journal)||!sameDraft(stored.draft,expected.draft)&&!sameDraft(stored.draft,draft))return{status:"changed",stored};const value=writePosRecovery({...stored,draft},storage);return value?{status:"saved",value}:{status:"failed"};}catch{return{status:"failed"};}}
/** A new send needs the stored draft to be the one that was checked, not only the same earlier send. */
export function beginPosOperation(value:PosRecovery,expectedJournal:PosRecovery["journal"],storage=posStorage()):PosRecovery|null{try{const next=posRecoverySchema.parse(value);if(next.journal?.status!=="uncertain")return null;const current=readPosRecovery(next.actorUserId,next.scope,storage);if(!sameJournal(current.journal,expectedJournal))return null;if(sameAttempt(current.journal,next.journal))return current;if(current.journal?.status==="uncertain"||current.journal?.request.operationKey===next.journal.request.operationKey||!sameDraft(current.draft,next.draft))return null;return writePosRecovery(next,storage);}catch{return null;}}
/** `nextDraft` decides what stays in the form, from the draft that is stored now. */
export function clearPosOperation(actorUserId:string,scope:PosRecovery["scope"],expectedJournal:NonNullable<PosRecovery["journal"]>,nextDraft:(draft:PosRecovery["draft"])=>PosRecovery["draft"],storage=posStorage()):PosRecovery|null{try{const current=readPosRecovery(actorUserId,scope,storage);if(current.journal?.status==="uncertain"||!sameJournal(current.journal,expectedJournal))return null;return writePosRecovery({...current,draft:nextDraft(current.draft),journal:null},storage);}catch{return null;}}
/** Advance only the matching current journal; post-await outcomes never overwrite newer unsent edits. */
export function advancePosOutcome(request:PosRequest,outcome:{status:"uncertain"|"rejected"|"confirmed";receipt?:z.infer<typeof posReceiptSchema>},storage=posStorage()):PosRecovery|null{try{const current=readPosRecovery(request.actorUserId,request.scope,storage);if(!current.journal||canonicalPosRequest(current.journal.request)!==canonicalPosRequest(request))return null;if(current.journal.status!=="uncertain")return current;const next={...current,journal:{...current.journal,status:outcome.status,...(outcome.status==="confirmed"?{receipt:outcome.receipt}:{})}};return writePosRecovery(next,storage);}catch{return null;}}
const damagedPrefix=(actorUserId:string,scope:PosRecovery["scope"])=>`${posKey(actorUserId,scope)}:damaged:`;
/** Kept from the moment a damaged record is set aside until the latest sales are read. That record may have held a send, and the doubt has to reach a reload and every other tab. */
export function posDoubtKey(actorUserId:string,scope:PosRecovery["scope"]){return`${posKey(actorUserId,scope)}:unchecked`;}
export function hasPosDoubt(actorUserId:string,scope:PosRecovery["scope"],storage=posStorage()):boolean{try{return!!storage&&storage.getItem(posDoubtKey(actorUserId,scope))!==null;}catch{return false;}}
/** Only after a read of the latest sales. If it can't be removed, the next page asks for that read again. */
export function settlePosDoubt(actorUserId:string,scope:PosRecovery["scope"],storage:Pick<Storage,"removeItem">|null=posStorage() as Storage|null):void{try{storage?.removeItem(posDoubtKey(actorUserId,scope));}catch{/* It stays, which is safe. */}}
export type SetAsidePos="set_aside"|"not_damaged"|"failed";
/** Moves a damaged record out of the way, only after a copy of it reads back the same. Run it inside a turn (recovery-lock.ts): it removes what it read, so no other tab may write in between. */
export function setAsidePosRecord(actorUserId:string,scope:PosRecovery["scope"],storage:Pick<Storage,"getItem"|"setItem"|"removeItem">|null=posStorage() as Storage|null):SetAsidePos{if(!storage)return"failed";try{
 const key=posKey(actorUserId,scope),raw=storage.getItem(key);
 try{parsePosRecovery(raw,actorUserId,scope);return"not_damaged";}catch(error){if(!(error instanceof PosRecordDamaged)||raw===null)return"failed";}
 const copy=`${damagedPrefix(actorUserId,scope)}${crypto.randomUUID()}`;storage.setItem(copy,raw);if(storage.getItem(copy)!==raw)return"failed";
 const doubt=posDoubtKey(actorUserId,scope);storage.setItem(doubt,"1");if(storage.getItem(doubt)===null)return"failed";
 storage.removeItem(key);return storage.getItem(key)===null?"set_aside":"failed";
}catch{return"failed";}}

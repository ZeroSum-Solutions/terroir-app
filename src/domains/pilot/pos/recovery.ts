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
/** What this device kept for sales is there but can't be read, as opposed to storage that can't be used at all. */
export class PosRecoveryDamaged extends Error{constructor(){super("pos_record_damaged");this.name="PosRecoveryDamaged";}}
export type PosSetAsideStorage=PosStorage&Pick<Storage,"removeItem">;
function posSetAsideStorage():PosSetAsideStorage|null{try{return globalThis.localStorage;}catch{return null;}}
export type SetAsidePos={status:"set_aside";backupKey:string}|{status:"not_damaged"}|{status:"failed"};
/** Moves a damaged record out of the way, only after a copy of it reads back identical. Nothing is deleted without that copy. */
export function setAsideDamagedPosRecovery(actorUserId:string,scope:PosRecovery["scope"],storage:PosSetAsideStorage|null=posSetAsideStorage()):SetAsidePos{
 if(!storage)return{status:"failed"};
 try{
  const key=posKey(actorUserId,scope),raw=storage.getItem(key);if(raw===null)return{status:"not_damaged"};
  try{parsePosRecovery(raw,actorUserId,scope);return{status:"not_damaged"};}catch(error){if(!(error instanceof PosRecoveryDamaged))return{status:"failed"};}
  const stamp=Date.now();let backupKey="",tries=0;do{backupKey=`${key}:damaged:${stamp}-${Math.random().toString(36).slice(2,8)}`;}while(storage.getItem(backupKey)!==null&&++tries<20);
  if(storage.getItem(backupKey)!==null)return{status:"failed"};
  storage.setItem(backupKey,raw);
  if(storage.getItem(backupKey)!==raw){try{storage.removeItem(backupKey);}catch{/* A bad copy is only clutter. */}return{status:"failed"};}
  // Web Storage has no compare-and-remove and no lock here, so a tab that saves between this check and the removal can lose its new draft. The window is tiny and the old bytes stay in the copy.
  if(storage.getItem(key)!==raw)return{status:"failed"};
  storage.removeItem(key);
  return storage.getItem(key)===null?{status:"set_aside",backupKey}:{status:"failed"};
 }catch{return{status:"failed"};}
}
/** Reads one stored value. A value that can't be parsed is damaged, which is not the same as a record for another person or venue. */
function parsePosRecovery(raw:string|null,actorUserId:string,scope:PosRecovery["scope"]):PosRecovery{let v:PosRecovery;try{v=raw!==null?posRecoverySchema.parse(JSON.parse(raw)):{actorUserId,scope,draft:emptyPosDraft(),journal:null};}catch{throw new PosRecoveryDamaged();}if(v.actorUserId!==actorUserId||!sameScope(v.scope,scope))throw new Error("pos_scope_mismatch");return v;}
export function readPosRecovery(actorUserId:string,scope:PosRecovery["scope"],storage=posStorage()):PosRecovery{if(!storage)throw new Error("storage_unavailable");return parsePosRecovery(storage.getItem(posKey(actorUserId,scope)),actorUserId,scope);}
function sameJournal(a:PosRecovery["journal"],b:PosRecovery["journal"]){return sameAttempt(a,b)&&(!a||!!b&&a.status===b.status&&JSON.stringify(a.receipt)===JSON.stringify(b.receipt));}
function sameAttempt(a:PosRecovery["journal"],b:PosRecovery["journal"]){return a===null&&b===null||!!a&&!!b&&canonicalPosRequest(a.request)===canonicalPosRequest(b.request)&&a.label===b.label;}
/** Null unless storage still holds exactly this at the end, so another tab's record is never taken for the one just written. */
function writePosRecovery(value:PosRecovery,storage:PosStorage|null){if(!storage)return null;const v=posRecoverySchema.parse(value);const key=posKey(v.actorUserId,v.scope);const raw=JSON.stringify(v);storage.setItem(key,raw);return storage.getItem(key)===raw&&JSON.stringify(readPosRecovery(v.actorUserId,v.scope,storage))===raw?v:null;}
function sameDraft(a:PosRecovery["draft"],b:PosRecovery["draft"]){return JSON.stringify(posDraftSchema.parse(a))===JSON.stringify(posDraftSchema.parse(b));}
export type SavedPosDraft={status:"saved";value:PosRecovery}|{status:"changed";stored:PosRecovery}|{status:"failed"};
/** Saves an edit over the version this screen last read. Someone else's newer edit is handed back, never replaced.
 * The latest outcome of the same send is kept. Starting, settling and clearing are explicit transitions. */
export function savePosDraft(expected:PosRecovery,draft:PosRecovery["draft"],storage=posStorage()):SavedPosDraft{try{const stored=readPosRecovery(expected.actorUserId,expected.scope,storage);if(!sameAttempt(stored.journal,expected.journal)||!sameDraft(stored.draft,expected.draft)&&!sameDraft(stored.draft,draft))return{status:"changed",stored};const value=writePosRecovery({...stored,draft},storage);return value?{status:"saved",value}:{status:"failed"};}catch{return{status:"failed"};}}
/** A new send needs the stored draft to be the one that was checked, not only the same earlier send. */
export function beginPosOperation(value:PosRecovery,expectedJournal:PosRecovery["journal"],storage=posStorage()):PosRecovery|null{try{const next=posRecoverySchema.parse(value);if(next.journal?.status!=="uncertain")return null;const current=readPosRecovery(next.actorUserId,next.scope,storage);if(!sameJournal(current.journal,expectedJournal))return null;if(sameAttempt(current.journal,next.journal))return current;if(current.journal?.status==="uncertain"||current.journal?.request.operationKey===next.journal.request.operationKey||!sameDraft(current.draft,next.draft))return null;return writePosRecovery(next,storage);}catch{return null;}}
/** `nextDraft` decides what stays in the form, from the draft that is stored now. */
export function clearPosOperation(actorUserId:string,scope:PosRecovery["scope"],expectedJournal:NonNullable<PosRecovery["journal"]>,nextDraft:(draft:PosRecovery["draft"])=>PosRecovery["draft"],storage=posStorage()):PosRecovery|null{try{const current=readPosRecovery(actorUserId,scope,storage);if(current.journal?.status==="uncertain"||!sameJournal(current.journal,expectedJournal))return null;return writePosRecovery({...current,draft:nextDraft(current.draft),journal:null},storage);}catch{return null;}}
/** Advance only the matching current journal; post-await outcomes never overwrite newer unsent edits. */
export function advancePosOutcome(request:PosRequest,outcome:{status:"uncertain"|"rejected"|"confirmed";receipt?:z.infer<typeof posReceiptSchema>},storage=posStorage()):PosRecovery|null{try{const current=readPosRecovery(request.actorUserId,request.scope,storage);if(!current.journal||canonicalPosRequest(current.journal.request)!==canonicalPosRequest(request))return null;if(current.journal.status!=="uncertain")return current;const next={...current,journal:{...current.journal,status:outcome.status,...(outcome.status==="confirmed"?{receipt:outcome.receipt}:{})}};return writePosRecovery(next,storage);}catch{return null;}}

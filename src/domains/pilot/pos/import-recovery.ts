import {z} from "zod";
import {custodyId,custodyScopeSchema,sameScope,type CustodyScope} from "@/domains/custody/contract";
import {canonicalPosImportRequest,matchesPosImportReceipt,posImportRequestSchema,posImportReceiptSchema,posImportDigestSchema,freezePosImportValue,preparePosImport,assertPreparedPosImport,type PreparedPosImport,type PosImportRequest,type PosImportReceipt} from "./import-contract";
import {parsePosCsv,POS_CSV_MAX_BYTES,posImportSha256} from "./import-csv";
import {posStorage,type PosStorage} from "./recovery";
export const posImportReviewSchema=z.strictObject({ordinal:z.number().int().min(1).max(1000),disposition:z.enum(["unreviewed","accepted","excluded","invalid"]),packageId:custodyId.nullable(),quantityMl:z.string().max(5),reason:z.string().max(200)});
export const posImportDraftSchema=z.strictObject({fileName:z.string().max(200),content:z.string().max(POS_CSV_MAX_BYTES),reviews:z.array(posImportReviewSchema).max(1000)});
export type PosImportDraft=z.infer<typeof posImportDraftSchema>;
export const posImportRecoverySchema=z.strictObject({version:z.literal(1),actorUserId:custodyId,scope:custodyScopeSchema,draft:posImportDraftSchema,journal:z.strictObject({request:posImportRequestSchema,requestSha256:posImportDigestSchema,acknowledgementSha256:posImportDigestSchema.optional(),status:z.enum(["uncertain","rejected","confirmed"]),receipt:posImportReceiptSchema.optional()}).nullable()}).superRefine((v,c)=>{
 if(v.journal&&(v.journal.request.actorUserId!==v.actorUserId||!sameScope(v.journal.request.scope,v.scope)||v.journal.status==="confirmed"&&(v.journal.acknowledgementSha256!==v.journal.requestSha256||!matchesPosImportReceipt(v.journal.request,v.journal.receipt))))c.addIssue({code:"custom",message:"pos_import_recovery_mismatch"});
 if(v.draft.reviews.length&&new Set(v.draft.reviews.map(r=>r.ordinal)).size!==v.draft.reviews.length)c.addIssue({code:"custom",message:"pos_import_duplicate_review"});
});
export type PosImportRecovery=z.infer<typeof posImportRecoverySchema>;
export type PosImportSnapshot={readonly key:string;readonly raw:string|null;readonly value:PosImportRecovery};
export type PosImportOutcome={status:"confirmed"|"uncertain"|"rejected";receipt?:PosImportReceipt;requestSha256?:string};
const snapshots=new WeakSet<object>();
export function posImportKey(user:string,scope:CustodyScope){return `terroir:pos-import:v1:${user}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`;}
export function emptyPosImportDraft():PosImportDraft{return {fileName:"",content:"",reviews:[]};}
function parseRecovery(raw:string|null,user:string,scope:CustodyScope):PosImportRecovery{
 const value=raw===null?posImportRecoverySchema.parse({version:1,actorUserId:user,scope,draft:emptyPosImportDraft(),journal:null}):posImportRecoverySchema.parse(JSON.parse(raw));
 if(value.actorUserId!==user||!sameScope(value.scope,scope))throw new Error("pos_import_recovery_scope");return value;
}
function mint(key:string,raw:string|null,value:PosImportRecovery):PosImportSnapshot{
 const token=freezePosImportValue({key,raw,value});snapshots.add(token);return token;
}
function assertToken(snapshot:PosImportSnapshot):void{
 if(!snapshots.has(snapshot)||snapshot.key!==posImportKey(snapshot.value.actorUserId,snapshot.value.scope))throw new Error("pos_import_snapshot_required");
}
/** Original bytes, including absence, are part of the module-minted token. */
export function capturePosImportSnapshot(user:string,scope:CustodyScope,storage=posStorage()):PosImportSnapshot{
 if(!storage)throw new Error("pos_import_storage_unavailable");const key=posImportKey(user,scope),raw=storage.getItem(key);
 return mint(key,raw,parseRecovery(raw,user,scope));
}
export function assertPosImportSnapshot(snapshot:PosImportSnapshot,storage=posStorage()):void{
 assertToken(snapshot);if(!storage||storage.getItem(snapshot.key)!==snapshot.raw)throw new Error("pos_import_snapshot_changed");
}
export async function readVerifiedPosImportSnapshot(user:string,scope:CustodyScope,storage=posStorage()):Promise<PosImportSnapshot>{
 const snapshot=capturePosImportSnapshot(user,scope,storage),journal=snapshot.value.journal;
 if(journal&&await posImportSha256(canonicalPosImportRequest(journal.request))!==journal.requestSha256)throw new Error("pos_import_recovery_digest_mismatch");
 assertPosImportSnapshot(snapshot,storage);return snapshot;
}
/** Complete every pure check BEFORE the final storage observation. */
function pendingBinding(snapshot:PosImportSnapshot,prepared:PreparedPosImport,body=prepared.body,digest=prepared.requestSha256):void{
 assertToken(snapshot);assertPreparedPosImport(prepared);const journal=snapshot.value.journal;
 if(!journal||journal.status!=="uncertain"||journal.requestSha256!==prepared.requestSha256||digest!==prepared.requestSha256||body!==prepared.body
 ||canonicalPosImportRequest(journal.request)!==prepared.body||snapshot.value.actorUserId!==prepared.request.actorUserId||!sameScope(snapshot.value.scope,prepared.request.scope))throw new Error("pos_import_pending_changed");
}
export function assertPendingPosImport(snapshot:PosImportSnapshot,prepared:PreparedPosImport,body:string,digest:string,storage=posStorage()):void{
 pendingBinding(snapshot,prepared,body,digest);assertPosImportSnapshot(snapshot,storage);
}
/** All transitions have exactly one consuming read, one write, one readback.
 * Return the already-created intended token; never reread, parse or adopt after it. */
function writeExact(expected:PosImportSnapshot,next:PosImportRecovery,storage:PosStorage|null):PosImportSnapshot|null{
 try{
  assertToken(expected);const value=posImportRecoverySchema.parse(next);
  if(value.actorUserId!==expected.value.actorUserId||!sameScope(value.scope,expected.value.scope))return null;
  const raw=JSON.stringify(value),intended=mint(expected.key,raw,value);
  if(!storage||storage.getItem(expected.key)!==expected.raw)return null;
  storage.setItem(expected.key,raw);
  if(storage.getItem(expected.key)!==raw)return null;
  return intended;
 }catch{return null;}
}
export function savePosImportDraftSnapshot(expected:PosImportSnapshot,draft:PosImportDraft,storage=posStorage()):PosImportSnapshot|null{
 try{assertToken(expected);if(expected.value.journal)return null;return writeExact(expected,{...expected.value,draft:posImportDraftSchema.parse(draft)},storage);}catch{return null;}
}
export function beginPosImportSnapshot(expected:PosImportSnapshot,prepared:PreparedPosImport,storage=posStorage()):PosImportSnapshot|null{
 try{
  assertToken(expected);assertPreparedPosImport(prepared);const current=expected.value,request=prepared.request;
  if(current.journal||request.actorUserId!==current.actorUserId||!sameScope(request.scope,current.scope))return null;
  const source=parsePosCsv(current.draft.content);
  if(request.command.content!==current.draft.content||request.command.fileName!==current.draft.fileName||source.length!==current.draft.reviews.length
   ||request.command.rows.length!==current.draft.reviews.length||request.command.rows.some((row,index)=>{const r=current.draft.reviews[index];return !r||r.ordinal!==row.ordinal||r.disposition!==row.disposition||r.reason!==row.reason
    ||(r.disposition==="accepted"?(r.packageId!==row.packageId||r.quantityMl!==String(row.quantityMl)):row.packageId!==null||row.quantityMl!==null);}))return null;
  return writeExact(expected,{...current,journal:{request,requestSha256:prepared.requestSha256,status:"uncertain"}},storage);
 }catch{return null;}
}
export function settlePosImportSnapshot(expected:PosImportSnapshot,prepared:PreparedPosImport,outcome:PosImportOutcome,storage=posStorage()):PosImportSnapshot|null{
 try{
  pendingBinding(expected,prepared);
  if(outcome.status==="confirmed"&&(outcome.requestSha256!==prepared.requestSha256||!matchesPosImportReceipt(prepared.request,outcome.receipt)))return null;
  return writeExact(expected,{...expected.value,journal:{...expected.value.journal!,status:outcome.status,
   ...(outcome.status==="confirmed"?{receipt:outcome.receipt,acknowledgementSha256:outcome.requestSha256}:{})}},storage);
 }catch{return null;}
}
export function clearPosImportSnapshot(expected:PosImportSnapshot,storage=posStorage()):PosImportSnapshot|null{
 try{assertToken(expected);if(expected.value.journal?.status==="uncertain")return null;
  return writeExact(expected,{...expected.value,journal:null,draft:expected.value.journal?.status==="confirmed"?emptyPosImportDraft():expected.value.draft},storage);
 }catch{return null;}
}
/** Compatibility values wrap token transitions. The active panel uses none. */
export function readPosImportRecovery(user:string,scope:CustodyScope,storage=posStorage()):PosImportRecovery{
 return posImportRecoverySchema.parse(capturePosImportSnapshot(user,scope,storage).value);
}
export async function readVerifiedPosImportRecovery(user:string,scope:CustodyScope,storage=posStorage()):Promise<PosImportRecovery>{
 return posImportRecoverySchema.parse((await readVerifiedPosImportSnapshot(user,scope,storage)).value);
}
function expectedValue(value:PosImportRecovery,storage:PosStorage|null):PosImportSnapshot{
 const snapshot=capturePosImportSnapshot(value.actorUserId,value.scope,storage);if(JSON.stringify(snapshot.value)!==JSON.stringify(value))throw new Error("pos_import_legacy_value_changed");return snapshot;
}
export function savePosImportDraft(expected:PosImportRecovery,draft:PosImportDraft,storage=posStorage()):PosImportRecovery|null{
 try{const token=savePosImportDraftSnapshot(expectedValue(expected,storage),draft,storage);return token?posImportRecoverySchema.parse(token.value):null;}catch{return null;}
}
export async function beginPosImport(expected:PosImportRecovery,request:PosImportRequest,requestSha256:string,storage=posStorage()):Promise<PosImportRecovery|null>{
 try{const token=expectedValue(expected,storage),prepared=await preparePosImport(request);if(prepared.requestSha256!==requestSha256)return null;const next=beginPosImportSnapshot(token,prepared,storage);return next?posImportRecoverySchema.parse(next.value):null;}catch{return null;}
}
export async function settlePosImport(request:PosImportRequest,outcome:PosImportOutcome,storage=posStorage()):Promise<PosImportRecovery|null>{
 try{const token=capturePosImportSnapshot(request.actorUserId,request.scope,storage),prepared=await preparePosImport(request),next=settlePosImportSnapshot(token,prepared,outcome,storage);return next?posImportRecoverySchema.parse(next.value):null;}catch{return null;}
}
export function clearPosImport(expected:PosImportRecovery,storage=posStorage()):PosImportRecovery|null{
 try{const next=clearPosImportSnapshot(expectedValue(expected,storage),storage);return next?posImportRecoverySchema.parse(next.value):null;}catch{return null;}
}

import {z} from "zod";
import {custodyId,custodyScopeSchema,sameScope} from "@/domains/custody/contract";
import {parsePosCsv,posImportSha256,POS_CSV_MAX_BYTES,validPosCsvTime,type PosCsvRow} from "./import-csv";
const ascii=(max:number)=>z.string().min(1).max(max).refine(v=>v===v.trim()&&/^[\x20-\x7e]+$/.test(v));
export const posImportDigestSchema=z.string().regex(/^[0-9a-f]{64}$/);
export const posImportRowSchema=z.strictObject({ordinal:z.number().int().min(1).max(1000),sourceEventId:ascii(200),sourceRevision:ascii(100),itemLabel:ascii(200),quantity:z.string().regex(/^[1-9][0-9]{0,6}$/).refine(v=>Number(v)<=1000000),unit:z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),financialStatus:z.enum(["sale","void","refund"]),occurredAt:z.string().refine(validPosCsvTime),disposition:z.enum(["accepted","excluded","invalid"]),reason:ascii(200),packageId:custodyId.nullable(),quantityMl:z.number().int().min(1).max(30000).nullable()}).refine(r=>r.disposition==="accepted"?r.packageId!==null&&r.quantityMl!==null:r.packageId===null&&r.quantityMl===null);
export type PosImportRow=z.infer<typeof posImportRowSchema>;
export const posImportCommandSchema=z.strictObject({version:z.literal(1),kind:z.literal("import"),sourceSystem:z.literal("synthetic_csv_v1"),schemaVersion:z.literal(1),fileName:ascii(200),content:z.string().max(POS_CSV_MAX_BYTES),contentSha256:posImportDigestSchema,reviewSha256:posImportDigestSchema,rights:z.literal("synthetic_fixture_owned"),rows:z.array(posImportRowSchema).min(1).max(1000)});
export const posImportRequestSchema=z.strictObject({actorUserId:custodyId,scope:custodyScopeSchema,operationKey:custodyId,command:posImportCommandSchema});
export type PosImportRequest=z.infer<typeof posImportRequestSchema>;
export const posImportReceiptSchema=z.strictObject({version:z.literal(1),kind:z.literal("pos_import"),operationKey:custodyId,tenantId:custodyId,venueId:custodyId,actorId:custodyId,batchId:custodyId,sourceSha256:posImportDigestSchema,reviewSha256:posImportDigestSchema,stockEffect:z.literal("none"),replayed:z.boolean(),rows:z.array(z.strictObject({ordinal:z.number().int().min(1).max(1000),disposition:z.enum(["accepted","excluded","invalid"]),observationId:custodyId.nullable()})).min(1).max(1000)});
export type PosImportReceipt=z.infer<typeof posImportReceiptSchema>;
export function canonicalPosImportRequest(value:unknown){return JSON.stringify(posImportRequestSchema.parse(value));}
export function matchesPosImportReceipt(request:PosImportRequest,value:unknown) {
 const parsed=posImportReceiptSchema.safeParse(value);if(!parsed.success)return false;const r=parsed.data;
 return r.actorId===request.scope.actorId&&r.tenantId===request.scope.tenantId&&r.venueId===request.scope.venueId&&r.operationKey===request.operationKey&&r.sourceSha256===request.command.contentSha256&&r.reviewSha256===request.command.reviewSha256&&r.rows.length===request.command.rows.length&&r.rows.every((row,index)=>row.ordinal===request.command.rows[index].ordinal&&row.disposition===request.command.rows[index].disposition&&(row.disposition==="accepted"?row.observationId!==null:row.observationId===null));
}
export const posImportAcknowledgementSchema=z.strictObject({actorUserId:custodyId,scope:custodyScopeSchema,canonicalRequest:z.string(),requestSha256:posImportDigestSchema,receipt:posImportReceiptSchema});
export async function matchesPosImportAcknowledgement(request:PosImportRequest,value:unknown){const p=posImportAcknowledgementSchema.safeParse(value);return p.success&&p.data.actorUserId===request.actorUserId&&sameScope(p.data.scope,request.scope)&&p.data.canonicalRequest===canonicalPosImportRequest(request)&&p.data.requestSha256===await posImportSha256(canonicalPosImportRequest(request))&&matchesPosImportReceipt(request,p.data.receipt);}
const sourceFields=["ordinal","sourceEventId","sourceRevision","itemLabel","quantity","unit","financialStatus","occurredAt"] as const;
export async function validatePosImportRequest(value:unknown,now=Date.now()):Promise<PosImportRequest>{
 const request=posImportRequestSchema.parse(value),command=request.command,source=parsePosCsv(command.content);
 if(source.length!==command.rows.length||source.some((row,index)=>sourceFields.some(field=>row[field]!==command.rows[index][field]))||source.some(row=>Date.parse(row.occurredAt)>now)||await posImportSha256(command.content)!==command.contentSha256||await posImportSha256(JSON.stringify(command.rows))!==command.reviewSha256)throw new Error("pos_import_invalid");
 return request;
}
export async function makePosImportRequest(actorUserId:string,scope:PosImportRequest["scope"],operationKey:string,fileName:string,content:string,rows:(PosCsvRow&Pick<PosImportRow,"disposition"|"reason"|"packageId"|"quantityMl">)[]){
 const parsedRows=rows.map(row=>posImportRowSchema.parse(row));return validatePosImportRequest({actorUserId,scope,operationKey,command:{version:1,kind:"import",sourceSystem:"synthetic_csv_v1",schemaVersion:1,fileName,content,contentSha256:await posImportSha256(content),reviewSha256:await posImportSha256(JSON.stringify(parsedRows)),rights:"synthetic_fixture_owned",rows:parsedRows}});
}
export const posImportCatalogSchema=z.strictObject({actorUserId:custodyId,scope:custodyScopeSchema,packages:z.array(z.strictObject({packageId:custodyId,label:z.string().min(1).max(2200),volumeMl:z.number().int().min(50).max(30000)})).max(10000)});
export type PosImportCatalog=z.infer<typeof posImportCatalogSchema>;

/** Runtime-minted immutable dispatch material. Callers cannot supply a claimed digest. */
export type PreparedPosImport = { readonly request: PosImportRequest; readonly body: string; readonly requestSha256: string };
const preparedImports = new WeakSet<object>();
export function freezePosImportValue<T>(value:T):T {
 if(typeof value==="object"&&value!==null&&!Object.isFrozen(value)){for(const child of Object.values(value))freezePosImportValue(child);Object.freeze(value);}return value;
}
export async function preparePosImport(input:unknown):Promise<PreparedPosImport> {
 // Copy and freeze before the first await; external mutation cannot change the body.
 const request=freezePosImportValue(posImportRequestSchema.parse(input)),body=canonicalPosImportRequest(request);
 await validatePosImportRequest(request);
 const requestSha256=await posImportSha256(body),prepared=freezePosImportValue({request,body,requestSha256});
 preparedImports.add(prepared);return prepared;
}
export function assertPreparedPosImport(value:PreparedPosImport):void {
 if(!preparedImports.has(value)||canonicalPosImportRequest(value.request)!==value.body||!posImportDigestSchema.safeParse(value.requestSha256).success)throw new Error("pos_import_prepared_required");
}

import {z} from "zod";
import {custodyId,type CustodyScope} from "@/domains/custody/contract";
import {posImportCatalogSchema} from "@/domains/pilot/pos/import-contract";
import type {ReceivingDb} from "./receiving-catalog";
import { ReceiptMismatchError } from "./receipt-mismatch";
import {validatePosImportRequest,matchesPosImportReceipt,posImportReceiptSchema,type PosImportRequest} from "@/domains/pilot/pos/import-contract";
/** Caller-authenticated client only. SQL independently validates original bytes/rows. */
export async function commitPosImport(client:ReceivingDb,value:PosImportRequest){
 const request=await validatePosImportRequest(value);
 const{data,error}=await client.rpc("pilot_commit_pos_import",{p_tenant_id:request.scope.tenantId,p_venue_id:request.scope.venueId,p_operation_key:request.operationKey,p_command:request.command});
 if(error)throw new Error(error.code==="42501"?"pos_import_denied":error.code==="22023"||error.code==="23505"||error.code==="PT409"?"pos_import_rejected":"pos_import_uncertain");
 if(!matchesPosImportReceipt(request,data))throw new ReceiptMismatchError("pos_import_uncertain");return posImportReceiptSchema.parse(data);
}

/** Canonical approval view supplies current approval rules even for sold-out lots. */
export async function readPosImportCatalog(client:ReceivingDb,actorUserId:string,scope:CustodyScope){
 const rowSchema=z.object({approval_id:custodyId,business_id:custodyId,venue_id:custodyId,package_id:custodyId,producer_name:z.string(),wine_name:z.string(),vintage_kind:z.enum(["year","non_vintage","unknown"]),vintage_year:z.number().int().nullable(),volume_ml:z.number().int().min(50).max(30000)});
 const packages=new Map<string,{packageId:string;label:string;volumeMl:number}>();let cursor:string|undefined;let count=0;
 for(;;){let query=client.from("pilot_v1_approved_catalog").select("approval_id,business_id,venue_id,package_id,producer_name,wine_name,vintage_kind,vintage_year,volume_ml").eq("business_id",scope.tenantId).eq("venue_id",scope.venueId).order("approval_id").range(0,999);if(cursor)query=query.gt("approval_id",cursor);
 const{data,error}=await query;if(error||!Array.isArray(data)||count+data.length>10000)throw new Error("pos_import_catalog_unavailable");count+=data.length;
 for(const value of data){const row=rowSchema.parse(value);if(row.business_id!==scope.tenantId||row.venue_id!==scope.venueId||cursor&&row.approval_id<=cursor)throw new Error("pos_import_catalog_unavailable");cursor=row.approval_id;
 const item={packageId:row.package_id,label:`${row.producer_name} · ${row.wine_name} · ${row.vintage_year??row.vintage_kind} · ${row.volume_ml} ml`,volumeMl:row.volume_ml};const previous=packages.get(item.packageId);if(previous&&JSON.stringify(previous)!==JSON.stringify(item))throw new Error("pos_import_catalog_unavailable");packages.set(item.packageId,item);}
 if(data.length===0)break;
 }
 return posImportCatalogSchema.parse({actorUserId,scope,packages:[...packages.values()].sort((a,b)=>a.label.localeCompare(b.label)||a.packageId.localeCompare(b.packageId))});
}

/** Opt-in v2 keeps its own strict canonical request/receipt; v1 above is unchanged. */
export async function commitPosImportV2(client:ReceivingDb,value:import("@/domains/pilot/pos/import-v2-contract").PosImportV2Request){
 const{validatePosImportV2Request,matchesPosImportV2Receipt,posImportV2ReceiptSchema}=await import("@/domains/pilot/pos/import-v2-contract");
 const request=await validatePosImportV2Request(value),{data,error}=await client.rpc("pilot_commit_pos_import",{p_tenant_id:request.scope.tenantId,p_venue_id:request.scope.venueId,p_operation_key:request.operationKey,p_command:request.command});
 if(error){if(error.code==="23505"&&error.message==="PHYSICAL_OPERATION_CONFLICT"){const ordinal=await alreadyImportedMappingOrdinal(client,request);if(ordinal!==null)throw new PosImportAlreadyMapped(ordinal);}
  throw new Error(error.code==="42501"?"pos_import_denied":["22023","23505","PT409"].includes(error.code??"")?"pos_import_rejected":"pos_import_uncertain");}
 if(!matchesPosImportV2Receipt(request,data))throw new ReceiptMismatchError("pos_import_uncertain");return posImportV2ReceiptSchema.parse(data);
}

/** Final refusal that names the mapping version an event/revision was already imported under. */
export class PosImportAlreadyMapped extends Error{
 constructor(readonly mappingOrdinal:number){super("pos_import_rejected");this.name="PosImportAlreadyMapped";}
}
const lookupChunk=50;
const chunks=<T,>(values:T[])=>Array.from({length:Math.ceil(values.length/lookupChunk)},(_,i)=>values.slice(i*lookupChunk,(i+1)*lookupChunk));
/**
 * Best-effort, read-only naming of a refusal. Returns the ordinal of the mapping version that an
 * already-observed event/revision is bound to when the request would bind it differently (or manually).
 * Any read fault or ambiguity yields null so the caller keeps the generic final refusal.
 */
async function alreadyImportedMappingOrdinal(client:ReceivingDb,request:import("@/domains/pilot/pos/import-v2-contract").PosImportV2Request):Promise<number|null>{
 try{
  const{tenantId,venueId}=request.scope,rows=request.command.rows.filter(r=>r.disposition==="accepted");
  if(!rows.length)return null;
  const observations=new Map<string,string>();
  for(const part of chunks([...new Set(rows.map(r=>r.sourceEventId))])){
   const{data,error}=await client.from("pilot_pos_observations").select("id,source_event_id,source_revision").eq("owner_tenant_id",tenantId).eq("venue_id",venueId).eq("source_system","synthetic_csv_v2").in("source_event_id",part);
   if(error||!Array.isArray(data))return null;
   for(const o of data)observations.set(JSON.stringify([o.source_event_id,o.source_revision]),o.id);
  }
  const existing=rows.map(r=>({row:r,observationId:observations.get(JSON.stringify([r.sourceEventId,r.sourceRevision]))})).filter(x=>x.observationId);
  if(!existing.length)return null;
  const bindings=new Map<string,string>();
  for(const part of chunks(existing.map(x=>x.observationId as string))){
   const{data,error}=await client.from("pilot_pos_mapping_bindings").select("observation_id,version_id").eq("owner_tenant_id",tenantId).eq("venue_id",venueId).in("observation_id",part);
   if(error||!Array.isArray(data))return null;
   for(const b of data)bindings.set(b.observation_id,b.version_id);
  }
  const differing=existing.find(x=>{const bound=bindings.get(x.observationId as string);return bound!==undefined&&bound!==x.row.mappingVersionId;});
  if(!differing)return null;
  const versionId=bindings.get(differing.observationId as string) as string;
  const{data,error}=await client.from("pilot_pos_mapping_versions").select("id,ordinal").eq("owner_tenant_id",tenantId).eq("venue_id",venueId).eq("id",versionId);
  if(error||!Array.isArray(data)||data.length!==1||!Number.isInteger(data[0].ordinal))return null;
  return data[0].ordinal as number;
 }catch{return null;}
}

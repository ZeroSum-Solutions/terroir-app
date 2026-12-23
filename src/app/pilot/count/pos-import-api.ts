import {matchesPosImportAcknowledgement,posImportAcknowledgementSchema,validatePosImportRequest,posImportCatalogSchema,preparePosImport,assertPreparedPosImport,type PreparedPosImport,type PosImportRequest,type PosImportReceipt} from "@/domains/pilot/pos/import-contract";
import {sameScope,type CustodyScope} from "@/domains/custody/contract";
import {readFetch} from "@/lib/pilot/read-fetch";
import {posQuery} from "./pos-api";
export async function submitPreparedPosImport(prepared:PreparedPosImport,beforeSend:(body:string,digest:string)=>boolean):Promise<{status:"confirmed";receipt:PosImportReceipt;requestSha256:string}|{status:"uncertain"|"rejected"}|{status:"blocked"}>{
 try{
  assertPreparedPosImport(prepared);const {request,body,requestSha256}=prepared;
  const url=`/api/pilot/pos/import${posQuery(request.scope)}`,options:RequestInit={method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body};
  await validatePosImportRequest(request);
  try{if(beforeSend(body,requestSha256)!==true)return {status:"blocked"};}catch{return {status:"blocked"};}
  const response=await fetch(url,options);
  const raw:unknown=await response.json().catch(()=>null);
  // Only the explicit transaction refusal is final. Denied/transport outcomes
  // do not authorize discarding a request that may have committed earlier.
  if(response.status===409&&typeof raw==="object"&&raw!==null&&"code" in raw&&raw.code==="pos_import_rejected"||response.status===400&&typeof raw==="object"&&raw!==null&&"code" in raw&&raw.code==="pos_import_invalid")return {status:"rejected"};
  if(!response.ok||!await matchesPosImportAcknowledgement(request,raw))return {status:"uncertain"};
  const acknowledgement=posImportAcknowledgementSchema.parse(raw);return {status:"confirmed",receipt:acknowledgement.receipt,requestSha256:acknowledgement.requestSha256};
 }catch{return {status:"uncertain"};}
}

/** Compatibility transport validates/mints once before entering prepared dispatch. */
export async function submitPosImport(input:PosImportRequest,beforeSend:(body:string,digest:string)=>boolean):ReturnType<typeof submitPreparedPosImport>{
 try{return await submitPreparedPosImport(await preparePosImport(input),beforeSend);}catch{return {status:"uncertain"};}
}

export async function loadPosImportCatalog(user:string,scope:CustodyScope,signal?:AbortSignal){
 const response=await readFetch(`/api/pilot/pos/import${posQuery(scope)}`,{cache:"no-store",signal});if(!response.ok)throw new Error("Import access or approved package choices are unavailable.");
 const catalog=posImportCatalogSchema.parse(await response.json());if(catalog.actorUserId!==user||!sameScope(catalog.scope,scope))throw new Error("Import choices belong to another account or venue.");return catalog;
}

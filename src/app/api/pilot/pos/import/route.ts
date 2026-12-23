import {posContext} from "@/adapters/pilot/pos-context";
import {commitPosImport,commitPosImportV2,readPosImportCatalog,PosImportAlreadyMapped} from "@/adapters/pilot/pos-import";
import {canonicalPosImportRequest,posImportRequestSchema,validatePosImportRequest,type PosImportRequest} from "@/domains/pilot/pos/import-contract";
import {posImportSha256} from "@/domains/pilot/pos/import-csv";
import {sameScope} from "@/domains/custody/contract";
import {readPilotJson,pilotBodyResponse} from "@/lib/pilot/request-body";
import {NO_STORE,pilotJson} from "@/lib/pilot/scope-context";
import {posImportV2RequestSchema,validatePosImportV2Request,canonicalPosImportV2Request} from "@/domains/pilot/pos/import-v2-contract";
import { noteFailure } from "@/lib/observability/note-failure";
export const POS_IMPORT_JSON_BYTES=3*1024*1024;
export async function POST(request:Request){
 try{
  const context=await posContext(request);if(context.kind==="response")return context.response;
  if(!context.permission)return pilotJson("POS reconciliation access is not assigned.",403);
  const raw:unknown=await readPilotJson(request,POS_IMPORT_JSON_BYTES);
  if(typeof raw==="object"&&raw!==null&&"command" in raw&&typeof raw.command==="object"&&raw.command!==null&&"version" in raw.command&&raw.command.version===2){
   const p=posImportV2RequestSchema.safeParse(raw);if(!p.success)return Response.json({code:"pos_import_invalid"},{status:400,headers:NO_STORE});
   if(p.data.actorUserId!==context.actorUserId||!sameScope(p.data.scope,context.scope))return pilotJson("Return to the original account and venue.",403);
   let operation;try{operation=await validatePosImportV2Request(p.data);}catch{return Response.json({code:"pos_import_invalid"},{status:400,headers:NO_STORE});}
   const receipt=await commitPosImportV2(context.client,operation),canonicalRequest=canonicalPosImportV2Request(operation);
   return Response.json({actorUserId:context.actorUserId,scope:context.scope,canonicalRequest,requestSha256:await posImportSha256(canonicalRequest),receipt},{headers:NO_STORE});
  }
  const parsed=posImportRequestSchema.safeParse(raw);
  if(!parsed.success)return Response.json({code:"pos_import_invalid"},{status:400,headers:NO_STORE});
  if(parsed.data.actorUserId!==context.actorUserId||!sameScope(parsed.data.scope,context.scope))return pilotJson("Return to the original account and venue.",403);
  let operation:PosImportRequest;try{operation=await validatePosImportRequest(parsed.data);}catch{return Response.json({code:"pos_import_invalid"},{status:400,headers:NO_STORE});}
  const receipt=await commitPosImport(context.client,operation),canonicalRequest=canonicalPosImportRequest(operation);
  return Response.json({actorUserId:context.actorUserId,scope:context.scope,canonicalRequest,requestSha256:await posImportSha256(canonicalRequest),receipt},{headers:NO_STORE});
 }catch(error){
  noteFailure(error);const bodyFailure=pilotBodyResponse(error);if(bodyFailure)return bodyFailure;
  if(error instanceof PosImportAlreadyMapped)return Response.json({code:"pos_import_rejected",message:`Already imported under mapping version ${error.mappingOrdinal}`,mappingVersion:error.mappingOrdinal},{status:409,headers:NO_STORE});
  if(error instanceof Error&&["pos_import_denied","pos_import_rejected"].includes(error.message))return Response.json({code:error.message},{status:error.message==="pos_import_denied"?403:409,headers:NO_STORE});
  return pilotJson("Import confirmation is unavailable. Retry the exact retained batch.",503);
 }
}

export async function GET(request:Request){try{
 const context=await posContext(request);if(context.kind==="response")return context.response;if(!context.permission)return pilotJson("POS reconciliation access is not assigned.",403);
 const catalog=await readPosImportCatalog(context.client,context.actorUserId,context.scope);
 const fresh=await posContext(request);if(fresh.kind==="response")return fresh.response;
 if(!fresh.permission||fresh.actorUserId!==context.actorUserId||!sameScope(fresh.scope,context.scope))return pilotJson("POS import access changed. Reload the original account and venue.",403);
 return Response.json(catalog,{headers:NO_STORE});
}catch(error){noteFailure(error);return pilotJson("Import package choices are unavailable.",503);}}

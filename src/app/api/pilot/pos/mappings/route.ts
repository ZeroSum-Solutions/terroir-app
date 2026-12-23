import {posContext} from "@/adapters/pilot/pos-context";
import {readPosMappings,commitPosMapping} from "@/adapters/pilot/pos-mappings";
import {readPosImportCatalog} from "@/adapters/pilot/pos-import";
import {mappingRequestSchema,canonicalMappingRequest} from "@/domains/pilot/pos/mapping-contract";
import {sameScope} from "@/domains/custody/contract";
import {readPilotJson,pilotBodyResponse} from "@/lib/pilot/request-body";
import {NO_STORE,pilotJson} from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";
export async function GET(request:Request){try{const c=await posContext(request);if(c.kind==="response")return c.response;if(!c.permission)return pilotJson("POS reconciliation access is not assigned.",403);
 const [mappings,catalog]=await Promise.all([readPosMappings(c.client,c.actorUserId,c.scope),readPosImportCatalog(c.client,c.actorUserId,c.scope)]);
 const fresh=await posContext(request);if(fresh.kind==="response")return fresh.response;if(!fresh.permission||fresh.actorUserId!==c.actorUserId||!sameScope(fresh.scope,c.scope))return pilotJson("Mapping access changed. Reload the original venue.",403);return Response.json({mappings,catalog},{headers:NO_STORE});
}catch(error){noteFailure(error);return pilotJson("Mapping review is unavailable.",503);}}
export async function POST(request:Request){try{const c=await posContext(request);if(c.kind==="response")return c.response;if(!c.permission)return pilotJson("POS reconciliation access is not assigned.",403);
 const p=mappingRequestSchema.safeParse(await readPilotJson(request));if(!p.success)return Response.json({code:"pos_mapping_invalid"},{status:400,headers:NO_STORE});
 if(p.data.actorUserId!==c.actorUserId||!sameScope(p.data.scope,c.scope))return pilotJson("Return to the original account and venue.",403);
 const receipt=await commitPosMapping(c.client,p.data);return Response.json({actorUserId:c.actorUserId,scope:c.scope,canonicalRequest:canonicalMappingRequest(p.data),receipt},{headers:NO_STORE});
}catch(e){noteFailure(e);const body=pilotBodyResponse(e);if(body)return body;if(e instanceof Error&&["pos_mapping_denied","pos_mapping_rejected"].includes(e.message))return Response.json({code:e.message},{status:e.message==="pos_mapping_denied"?403:409,headers:NO_STORE});return pilotJson("Mapping confirmation is uncertain. Retry the exact retained review.",503);}}

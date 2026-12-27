import {createHash} from "node:crypto";
import {physicalContext} from "@/adapters/pilot/physical-api";
import {readVenuePlaces,commitVenuePlace} from "@/adapters/pilot/venue-places";
import {venuePlaceRequestSchema,canonicalVenuePlaceRequest} from "@/domains/custody/venue-place-contract";
import {sameScope} from "@/domains/custody/contract";
import {readPilotJson,pilotBodyResponse} from "@/lib/pilot/request-body";
import {NO_STORE,pilotJson} from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";
export async function GET(request:Request){try{const c=await physicalContext(request);if(c.kind==="response")return c.response;
 const workspace=await readVenuePlaces(c.client,c.actorUserId,c.scope),fresh=await physicalContext(request);if(fresh.kind==="response")return fresh.response;if(fresh.actorUserId!==c.actorUserId||!sameScope(fresh.scope,c.scope))return pilotJson("Venue access changed. Reload the original venue.",403);return Response.json(workspace,{headers:NO_STORE});
}catch(e){noteFailure(e);if(e instanceof Error&&e.message==="venue_places_denied")return Response.json({code:"venue_places_denied",message:"Venue places are unavailable."},{status:403,headers:NO_STORE});return pilotJson("Venue places are unavailable.",503);}}
export async function POST(request:Request){try{const c=await physicalContext(request);if(c.kind==="response")return c.response;const parsed=venuePlaceRequestSchema.safeParse(await readPilotJson(request));if(!parsed.success)return pilotJson("Check the exact place or sealed bottle review.",400);
 const operation=parsed.data;if(operation.actorUserId!==c.actorUserId||!sameScope(operation.scope,c.scope))return pilotJson("Return to the original account and venue.",403);
 const receipt=await commitVenuePlace(c.client,operation);return Response.json({actorUserId:c.actorUserId,scope:c.scope,canonicalRequest:canonicalVenuePlaceRequest(operation),requestSha256:createHash("sha256").update(canonicalVenuePlaceRequest(operation)).digest("hex"),receipt},{headers:NO_STORE});
}catch(e){noteFailure(e);const body=pilotBodyResponse(e);if(body)return body;if(e instanceof Error&&["venue_places_denied","venue_places_rejected"].includes(e.message))return Response.json({code:e.message},{status:e.message==="venue_places_denied"?403:409,headers:NO_STORE});return pilotJson("Placement confirmation is uncertain. Retry the exact retained review.",503);}}

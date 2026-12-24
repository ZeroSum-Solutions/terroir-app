import {z} from "zod";
import {custodyScopeSchema,sameScope,type CustodyScope} from "@/domains/custody/contract";
import {canonicalVenuePlaceRequest,venuePlaceReceiptSchema,matchesVenuePlaceReceipt,venuePlacesWorkspaceSchema,type VenuePlaceRequest} from "@/domains/custody/venue-place-contract";
import {venuePlaceSha256} from "@/domains/custody/venue-place-recovery";
import { readFetch } from "@/lib/pilot/read-fetch";
function url(scope:CustodyScope){return`/api/pilot/places?${new URLSearchParams({businessId:scope.tenantId,venueId:scope.venueId})}`;}
/** The places read said this person no longer has place access, as opposed to places being out of reach or the venue changing mid-request. Only the coded refusal counts. */
export class VenuePlacesDeniedError extends Error{constructor(){super("places_denied");this.name="VenuePlacesDeniedError";}}
export async function loadVenuePlaces(user:string,scope:CustodyScope,signal?:AbortSignal){const response=await readFetch(url(scope),{cache:"no-store",signal});if(response.status===403){const coded=await response.json().then(v=>z.object({code:z.literal("venue_places_denied")}).safeParse(v).success,()=>false);throw coded?new VenuePlacesDeniedError():new Error("places_unavailable");}if(!response.ok)throw new Error("places_unavailable");const workspace=venuePlacesWorkspaceSchema.parse(await response.json());if(workspace.actorUserId!==user||!sameScope(workspace.scope,scope))throw new Error("places_scope_mismatch");return workspace;}
export async function submitVenuePlace(request:VenuePlaceRequest,beforeSend:(body:string)=>boolean){try{const body=canonicalVenuePlaceRequest(request),digest=await venuePlaceSha256(body),urlValue=url(request.scope),options:RequestInit={method:"POST",headers:{"content-type":"application/json"},body,cache:"no-store"};
 try{if(beforeSend(body)!==true)return{status:"blocked"} as const;}catch{return{status:"blocked"} as const;}
 const response=await fetch(urlValue,options);
 if(response.status===409){const body=z.object({code:z.literal("venue_places_rejected")}).safeParse(await response.json());if(body.success)return{status:"rejected"} as const;}
 if(!response.ok)return{status:"uncertain"} as const;
 const acknowledgement=z.strictObject({actorUserId:z.string(),scope:custodyScopeSchema,canonicalRequest:z.string(),requestSha256:z.string().regex(/^[0-9a-f]{64}$/),receipt:venuePlaceReceiptSchema}).parse(await response.json());if(acknowledgement.actorUserId!==request.actorUserId||!sameScope(acknowledgement.scope,request.scope)||acknowledgement.canonicalRequest!==canonicalVenuePlaceRequest(request)||acknowledgement.requestSha256!==digest||!matchesVenuePlaceReceipt(request,acknowledgement.receipt))return{status:"uncertain"} as const;return{status:"confirmed",receipt:acknowledgement.receipt} as const;
}catch{return{status:"uncertain"} as const;}}

import {z} from "zod";
import {custodyId,custodyScopeSchema,type CustodyScope} from "@/domains/custody/contract";
import {venuePlaceSchema,venuePlacesWorkspaceSchema,venuePlaceRequestSchema,venuePlaceReceiptSchema,matchesVenuePlaceReceipt,type VenuePlaceRequest} from "@/domains/custody/venue-place-contract";
import type {ReceivingDb} from "./receiving-catalog";
import { ReceiptMismatchError } from "./receipt-mismatch";
const grantSchema=z.object({actor_id:custodyId,tenant_id:custodyId,tenant_kind:z.literal("business"),scope_kind:z.enum(["business_all","venue"]),venue_id:custodyId.nullable(),can_view_catalog:z.boolean(),can_manage_places:z.boolean(),can_place_sealed:z.boolean(),revoked_at:z.null()});
export async function readVenuePlacePermissions(client:ReceivingDb,scope:CustodyScope){
 const{data,error}=await client.from("scope_grants").select("actor_id,tenant_id,tenant_kind,scope_kind,venue_id,can_view_catalog,can_manage_places,can_place_sealed,revoked_at").eq("actor_id",scope.actorId).eq("tenant_id",scope.tenantId).is("revoked_at",null);
 const parsed=z.array(grantSchema).safeParse(data);if(error||!parsed.success)throw new Error("venue_places_unavailable");
 const covering=parsed.data.filter(g=>g.actor_id===scope.actorId&&g.tenant_id===scope.tenantId&&g.can_view_catalog&&(g.scope_kind==="business_all"||g.venue_id===scope.venueId));
 if(!covering.length)throw new Error("venue_places_denied");return{managePlaces:covering.some(g=>g.can_manage_places),placeSealed:covering.some(g=>g.can_place_sealed)};
}
export async function readVenuePlaces(client:ReceivingDb,actorUserId:string,rawScope:CustodyScope){const scope=custodyScopeSchema.parse(rawScope);await readVenuePlacePermissions(client,scope);
 const places:z.infer<typeof venuePlaceSchema>[]=[];let cursor:string|undefined;
 for(;;){let q=client.from("custody_locations").select("id,tenant_id,venue_id,parent_location_id,kind,name,active").eq("tenant_id",scope.tenantId).eq("venue_id",scope.venueId).order("id").range(0,999);if(cursor)q=q.gt("id",cursor);const{data,error}=await q;
 if(error||!Array.isArray(data)||data.length>1000||places.length+data.length>10000)throw new Error("venue_places_unavailable");
 for(const value of data){const row=z.object({id:custodyId,tenant_id:custodyId,venue_id:custodyId,parent_location_id:custodyId.nullable(),kind:venuePlaceSchema.shape.kind,name:z.string(),active:z.boolean()}).parse(value);if(row.tenant_id!==scope.tenantId||row.venue_id!==scope.venueId||cursor&&row.id<=cursor)throw new Error("venue_places_unavailable");cursor=row.id;places.push(venuePlaceSchema.parse({placeId:row.id,parentId:row.parent_location_id,kind:row.kind,name:row.name,active:row.active}));}if(data.length===0)break; // A short page is not an end marker: a hosted row cap below 1000 would truncate silently.
 }
 const permissions=await readVenuePlacePermissions(client,scope);
 return venuePlacesWorkspaceSchema.parse({actorUserId,scope,permissions,places:places.sort((a,b)=>a.name.localeCompare(b.name)||a.kind.localeCompare(b.kind)||a.placeId.localeCompare(b.placeId))});
}
export async function commitVenuePlace(client:ReceivingDb,value:VenuePlaceRequest){const request=venuePlaceRequestSchema.parse(value),{data,error}=await client.rpc("pilot_commit_venue_place",{p_tenant_id:request.scope.tenantId,p_venue_id:request.scope.venueId,p_operation_key:request.operationKey,p_command:request.command});
 if(error)throw new Error(error.code==="42501"?"venue_places_denied":["22023","23505","PT409","23514"].includes(error.code??"")?"venue_places_rejected":"venue_places_uncertain");if(!matchesVenuePlaceReceipt(request,data))throw new ReceiptMismatchError("venue_places_uncertain");return venuePlaceReceiptSchema.parse(data);
}

import { z } from "zod";
import { physicalContext } from "./physical-api";
import { custodyId } from "@/domains/custody/contract";
import { pilotJson } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";
export async function posContext(request:Request){if(new URL(request.url).searchParams.has("tenantId"))return{kind:"response",response:pilotJson("Select a business venue for POS corroboration.",400)} as const;const c=await physicalContext(request);if(c.kind==="response")return c;const {data,error}=await c.client.from("scope_grants").select("actor_id,tenant_id,tenant_kind,scope_kind,venue_id,can_reconcile_pos,revoked_at").eq("actor_id",c.scope.actorId).eq("tenant_id",c.scope.tenantId).is("revoked_at",null);
 const grants=z.array(z.object({actor_id:custodyId,tenant_id:custodyId,tenant_kind:z.literal("business"),scope_kind:z.enum(["business_all","venue"]),venue_id:custodyId.nullable(),can_reconcile_pos:z.boolean(),revoked_at:z.null()})).safeParse(data);
 if(error||!grants.success){noteFailure(error??grants.error);return{kind:"response",response:pilotJson("POS access is temporarily unavailable.",503)} as const;}
 const permission=grants.data.some(g=>g.actor_id===c.scope.actorId&&g.tenant_id===c.scope.tenantId&&g.can_reconcile_pos&&(g.scope_kind==="business_all"||g.scope_kind==="venue"&&g.venue_id===c.scope.venueId));return{...c,permission};}

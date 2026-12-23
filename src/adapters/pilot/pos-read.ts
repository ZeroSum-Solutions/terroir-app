import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { custodyId,type CustodyScope } from "@/domains/custody/contract";
import { posWorkspaceSchema,posObservationSchema,posEventSchema,posLinkSchema } from "@/domains/pilot/pos/contract";
import { readPosImportCatalog } from "./pos-import";
import { readReceivedNames } from "./pos-read-names";
import { chunked,inTurns,readPosWindow } from "./pos-window-read";

const historicalLotProjection = "id,owner_tenant_id,package_id,origin_disposition_id,"
 + "disposition:receipt_line_dispositions!stock_lots_origin_disposition_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,receipt_line_id,"
 + "line:receipt_lines!receipt_line_dispositions_receipt_line_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,venue_id,received_package_id,receipt_id,"
 + "receipt:receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey!inner(id,owner_tenant_id,venue_id)))";
const historicalLotSchema=z.object({id:custodyId,owner_tenant_id:custodyId,package_id:custodyId,origin_disposition_id:custodyId,
 disposition:z.object({id:custodyId,owner_tenant_id:custodyId,receipt_line_id:custodyId,
 line:z.object({id:custodyId,owner_tenant_id:custodyId,venue_id:custodyId,received_package_id:custodyId,receipt_id:custodyId,
 receipt:z.object({id:custodyId,owner_tenant_id:custodyId,venue_id:custodyId})})})});
/** Immutable receipt lineage survives zero balances and closed/retired bottles. */
function historicalLots(client:ReceivingDb,scope:CustodyScope,lotIds:readonly string[]){return inTurns(chunked(lotIds).map(chunk=>()=>historicalLotChunk(client,scope,chunk)));}
async function historicalLotChunk(client:ReceivingDb,scope:CustodyScope,lotIds:string[]){
 const rows:z.infer<typeof historicalLotSchema>[]=[];let cursor:string|undefined;
 for(;;){let query=client.from("stock_lots").select(historicalLotProjection).eq("owner_tenant_id",scope.tenantId)
 .eq("disposition.owner_tenant_id",scope.tenantId).eq("disposition.line.owner_tenant_id",scope.tenantId)
 .eq("disposition.line.venue_id",scope.venueId).eq("disposition.line.receipt.owner_tenant_id",scope.tenantId)
 .eq("disposition.line.receipt.venue_id",scope.venueId).in("id",lotIds).order("id").range(0,999);
 if(cursor)query=query.gt("id",cursor);const{data,error}=await query;
 if(error||!Array.isArray(data)||rows.length+data.length>10000)throw new Error("pos_history_unavailable");
 for(const value of data){const r=historicalLotSchema.parse(value),d=r.disposition,l=d.line;
 if([r.owner_tenant_id,d.owner_tenant_id,l.owner_tenant_id,l.receipt.owner_tenant_id].some(id=>id!==scope.tenantId)
 ||l.venue_id!==scope.venueId||l.receipt.venue_id!==scope.venueId||r.origin_disposition_id!==d.id
 ||d.receipt_line_id!==l.id||l.receipt_id!==l.receipt.id||r.package_id!==l.received_package_id
 ||cursor&&r.id<=cursor)throw new Error("pos_history_scope_mismatch");
 rows.push(r);cursor=r.id;}
 if(data.length===0)return rows;
 }
}
/** Throws unless the person still has sales access now. A long read can outlast it. `pos_read_denied` means it is confirmed gone; a lookup that failed says nothing about it. */
export async function assertFreshPosRead(client:ReceivingDb,scope:CustodyScope){
 const{data,error}=await client.from("scope_grants").select("actor_id,tenant_id,tenant_kind,scope_kind,venue_id,can_reconcile_pos,revoked_at")
 .eq("actor_id",scope.actorId).eq("tenant_id",scope.tenantId).is("revoked_at",null);
 const grants=z.array(z.object({actor_id:custodyId,tenant_id:custodyId,tenant_kind:z.literal("business"),scope_kind:z.enum(["business_all","venue"]),venue_id:custodyId.nullable(),can_reconcile_pos:z.boolean(),revoked_at:z.null()})).safeParse(data);
 if(error||!grants.success)throw new Error("pos_access_unavailable");
 if(!grants.data.some(g=>g.actor_id===scope.actorId&&g.tenant_id===scope.tenantId&&g.can_reconcile_pos&&(g.scope_kind==="business_all"||g.venue_id===scope.venueId)))throw new Error("pos_read_denied");
}
/** `until` ends an older window; without it the read covers the latest days. */
export async function readPosWorkspace(client:ReceivingDb,actorUserId:string,scope:CustodyScope,until:string|null=null,now=new Date()){
 // Every wine on the list can be chosen, in stock or not: the last bottle may be sold before its sale is entered.
 const [read,{packages}]=await Promise.all([readPosWindow(client,scope,until,now),readPosImportCatalog(client,actorUserId,scope)]);
 const rawLots=await historicalLots(client,scope,[...new Set(read.pours.map(e=>e.lot_id))]);
 const seen=new Set<string>();function check(id:string,tenant:string,venue:string|null){if(tenant!==scope.tenantId||venue!==scope.venueId||seen.has(id))throw new Error("pos_scope_mismatch");seen.add(id);}
 const observations=read.observations.map(r=>{check(r.id,r.owner_tenant_id,r.venue_id);return posObservationSchema.parse({id:r.id,packageId:r.package_id,sourceSystem:r.source_system,sourceEventId:r.source_event_id,sourceRevision:r.source_revision,quantityMl:r.quantity_ml,financialStatus:r.financial_status,occurredAt:r.occurred_at,recordedAt:r.recorded_at,sourceRef:r.source_ref,provenance:r.provenance});});
 if(new Set(observations.map(o=>JSON.stringify([o.sourceSystem,o.sourceEventId,o.sourceRevision]))).size!==observations.length)throw new Error("pos_duplicate_external_record");
 const links=read.links.map(r=>{check(r.id,r.owner_tenant_id,r.venue_id);return posLinkSchema.parse({id:r.id,observationId:r.observation_id,physicalEventId:r.physical_event_id,linkedAt:r.linked_at});});
 const lotPackages=new Map<string,string>();for(const r of rawLots){check(r.id,r.owner_tenant_id,r.disposition.line.venue_id);lotPackages.set(r.id,r.package_id);}
 const state=z.object({remainingMl:z.number().int().min(0).max(30000)});
 const events=read.pours.map(e=>{check(e.id,e.owner_tenant_id,e.venue_id);const quantity=state.parse(e.before_state).remainingMl-state.parse(e.after_state).remainingMl;return posEventSchema.parse({id:e.id,packageId:lotPackages.get(e.lot_id),bottleId:e.bottle_id,quantityMl:quantity,occurredAt:e.occurred_at,undone:read.undone.has(e.id),...(read.comped.has(e.id)?{comped:true}:{})});});
 const observationIds=new Set(observations.map(o=>o.id)),eventIds=new Set(events.map(e=>e.id));
 if(new Set(links.map(l=>l.observationId)).size!==links.length||new Set(links.map(l=>l.physicalEventId)).size!==links.length||links.some(l=>!observationIds.has(l.observationId)||!eventIds.has(l.physicalEventId)))throw new Error("pos_link_invalid");
 const listed=new Set(packages.map(p=>p.packageId)),unlisted=[...new Set([...observations,...events].map(r=>r.packageId))].filter(id=>!listed.has(id));
 const names=await readReceivedNames(client,scope,unlisted);
 await assertFreshPosRead(client,scope);
 return posWorkspaceSchema.parse({actorUserId,scope,permission:true,packages,...(names.length?{names}:{}),observations,events,links,period:read.period});}

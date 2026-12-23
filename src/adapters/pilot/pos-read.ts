import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { custodyId,type CustodyScope } from "@/domains/custody/contract";
import { posWorkspaceSchema,posObservationSchema,posEventSchema,posLinkSchema,posPackageSchema } from "@/domains/pilot/pos/contract";
import { readPhysicalStock } from "./physical-stock";
async function pages(client:ReceivingDb,table:string,columns:string,key:string,scope:CustodyScope,ownerColumn="owner_tenant_id",venueColumn="venue_id"){
 const rows:unknown[]=[];let cursor:string|undefined;for(;;){let q=client.from(table).select(columns).eq(ownerColumn,scope.tenantId).eq(venueColumn,scope.venueId).order(key).range(0,999);if(cursor)q=q.gt(key,cursor);const{data,error}=await q;if(error||!Array.isArray(data)||rows.length+data.length>10000)throw new Error("pos_read_unavailable");rows.push(...data);if(data.length===0)return rows;const next=custodyId.parse(z.record(z.string(),z.unknown()).parse(data[data.length-1])[key]);if(cursor&&next<=cursor)throw new Error("pos_cursor_invalid");cursor=next;}}

const historicalLotProjection = "id,owner_tenant_id,package_id,origin_disposition_id,"
 + "disposition:receipt_line_dispositions!stock_lots_origin_disposition_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,receipt_line_id,"
 + "line:receipt_lines!receipt_line_dispositions_receipt_line_id_owner_tenant_id_fkey!inner(id,owner_tenant_id,venue_id,received_package_id,receipt_id,"
 + "receipt:receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey!inner(id,owner_tenant_id,venue_id)))";
const historicalLotSchema=z.object({id:custodyId,owner_tenant_id:custodyId,package_id:custodyId,origin_disposition_id:custodyId,
 disposition:z.object({id:custodyId,owner_tenant_id:custodyId,receipt_line_id:custodyId,
 line:z.object({id:custodyId,owner_tenant_id:custodyId,venue_id:custodyId,received_package_id:custodyId,receipt_id:custodyId,
 receipt:z.object({id:custodyId,owner_tenant_id:custodyId,venue_id:custodyId})})})});
/** Immutable receipt lineage survives zero balances and closed/retired bottles. */
async function historicalLots(client:ReceivingDb,scope:CustodyScope){
 const rows:z.infer<typeof historicalLotSchema>[]=[];let cursor:string|undefined;
 for(;;){let query=client.from("stock_lots").select(historicalLotProjection).eq("owner_tenant_id",scope.tenantId)
 .eq("disposition.owner_tenant_id",scope.tenantId).eq("disposition.line.owner_tenant_id",scope.tenantId)
 .eq("disposition.line.venue_id",scope.venueId).eq("disposition.line.receipt.owner_tenant_id",scope.tenantId)
 .eq("disposition.line.receipt.venue_id",scope.venueId).order("id").range(0,999);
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
async function assertFreshPosRead(client:ReceivingDb,scope:CustodyScope){
 const{data,error}=await client.from("scope_grants").select("actor_id,tenant_id,tenant_kind,scope_kind,venue_id,can_reconcile_pos,revoked_at")
 .eq("actor_id",scope.actorId).eq("tenant_id",scope.tenantId).is("revoked_at",null);
 const grants=z.array(z.object({actor_id:custodyId,tenant_id:custodyId,tenant_kind:z.literal("business"),scope_kind:z.enum(["business_all","venue"]),venue_id:custodyId.nullable(),can_reconcile_pos:z.boolean(),revoked_at:z.null()})).safeParse(data);
 if(error||!grants.success||!grants.data.some(g=>g.actor_id===scope.actorId&&g.tenant_id===scope.tenantId&&g.can_reconcile_pos&&(g.scope_kind==="business_all"||g.venue_id===scope.venueId)))throw new Error("pos_read_denied");
}
export async function readPosWorkspace(client:ReceivingDb,actorUserId:string,scope:CustodyScope){
 // Links and comps first: the pour or sale each one names was already there, so a row added during the read cannot name one the later reads miss.
 const [rawLinks,rawComps]=await Promise.all([
 pages(client,"pilot_pos_links","id,owner_tenant_id,venue_id,observation_id,physical_event_id,linked_at","id",scope),
 pages(client,"pilot_pour_comps","id,owner_tenant_id,venue_id,pour_event_id","id",scope)]);
 const [rawObservations,rawEvents,rawLots,rawCatalog,stock]=await Promise.all([
 pages(client,"pilot_pos_observations","id,owner_tenant_id,venue_id,package_id,source_system,source_event_id,source_revision,quantity_ml,financial_status,occurred_at,recorded_at,source_ref,provenance","id",scope),
 pages(client,"physical_stock_events","id,owner_tenant_id,venue_id,bottle_id,lot_id,event_kind,before_state,after_state,occurred_at,reverses_event_id","id",scope),
 historicalLots(client,scope),
 pages(client,"pilot_v1_approved_catalog","approval_id,business_id,venue_id,package_id,producer_name,wine_name,volume_ml","approval_id",scope,"business_id"),readPhysicalStock(client,scope)]);
 const seen=new Set<string>();function check(id:string,tenant:string,venue:string|null){if(tenant!==scope.tenantId||venue!==scope.venueId||seen.has(id))throw new Error("pos_scope_mismatch");seen.add(id);}
 const observations=rawObservations.map(v=>{const r=z.object({id:custodyId,owner_tenant_id:custodyId,venue_id:custodyId,package_id:custodyId,source_system:posObservationSchema.shape.sourceSystem,source_event_id:z.string(),source_revision:z.string(),quantity_ml:z.number(),financial_status:posObservationSchema.shape.financialStatus,occurred_at:z.string(),recorded_at:z.string(),source_ref:z.string(),provenance:posObservationSchema.shape.provenance}).parse(v);check(r.id,r.owner_tenant_id,r.venue_id);return posObservationSchema.parse({id:r.id,packageId:r.package_id,sourceSystem:r.source_system,sourceEventId:r.source_event_id,sourceRevision:r.source_revision,quantityMl:r.quantity_ml,financialStatus:r.financial_status,occurredAt:r.occurred_at,recordedAt:r.recorded_at,sourceRef:r.source_ref,provenance:r.provenance});});
 if(new Set(observations.map(o=>JSON.stringify([o.sourceSystem,o.sourceEventId,o.sourceRevision]))).size!==observations.length)throw new Error("pos_duplicate_external_record");
 const links=rawLinks.map(v=>{const r=z.object({id:custodyId,owner_tenant_id:custodyId,venue_id:custodyId,observation_id:custodyId,physical_event_id:custodyId,linked_at:z.string()}).parse(v);check(r.id,r.owner_tenant_id,r.venue_id);return posLinkSchema.parse({id:r.id,observationId:r.observation_id,physicalEventId:r.physical_event_id,linkedAt:r.linked_at});});
 const lotPackages=new Map<string,string>();for(const r of rawLots){check(r.id,r.owner_tenant_id,r.disposition.line.venue_id);lotPackages.set(r.id,r.package_id);}
 const eventRows=rawEvents.map(v=>{const r=z.object({id:custodyId,owner_tenant_id:custodyId,venue_id:custodyId,bottle_id:custodyId.nullable(),lot_id:custodyId,event_kind:z.enum(["open","pour","waste","close","undo","count","move","sealed_count","write_off"]),before_state:z.unknown(),after_state:z.unknown(),occurred_at:z.string(),reverses_event_id:custodyId.nullable()}).parse(v);check(r.id,r.owner_tenant_id,r.venue_id);return r;});
 const comped=new Set(rawComps.map(v=>{const r=z.object({id:custodyId,owner_tenant_id:custodyId,venue_id:custodyId,pour_event_id:custodyId}).parse(v);check(r.id,r.owner_tenant_id,r.venue_id);return r.pour_event_id;}));
 const undone=new Set(eventRows.filter(e=>e.event_kind==="undo").map(e=>e.reverses_event_id));const events=eventRows.filter(e=>e.event_kind==="pour").map(e=>{const state=z.object({remainingMl:z.number().int().min(0).max(30000)});const quantity=state.parse(e.before_state).remainingMl-state.parse(e.after_state).remainingMl;return posEventSchema.parse({id:e.id,packageId:lotPackages.get(e.lot_id),bottleId:e.bottle_id,quantityMl:quantity,occurredAt:e.occurred_at,undone:undone.has(e.id),...(comped.has(e.id)?{comped:true}:{})});});
 if(comped.size!==rawComps.length||events.filter(e=>e.comped).length!==comped.size)throw new Error("pos_comp_invalid");
 if(new Set(links.map(l=>l.observationId)).size!==links.length||new Set(links.map(l=>l.physicalEventId)).size!==links.length||links.some(l=>!observations.some(o=>o.id===l.observationId)||!events.some(e=>e.id===l.physicalEventId)))throw new Error("pos_link_invalid");
 const available=new Map<string,{label:string;volumeMl:number}>();for(const i of [...stock.lots.filter(l=>l.packageCount>0).map(l=>l.identity),...stock.bottles.filter(b=>b.bottle.status==="open"&&b.bottle.remainingMl>0).map(b=>b.identity)])available.set(i.packageId,{label:`${i.producerName} · ${i.wineName} · ${i.vintageYear??i.vintageKind} · ${i.volumeMl} ml`,volumeMl:i.volumeMl});
 const packages=new Map<string,z.infer<typeof posPackageSchema>>();for(const v of rawCatalog){const r=z.object({approval_id:custodyId,business_id:custodyId,venue_id:custodyId,package_id:custodyId,producer_name:z.string(),wine_name:z.string(),volume_ml:z.number().int()}).parse(v);check(r.approval_id,r.business_id,r.venue_id);const stocked=available.get(r.package_id);if(stocked){if(stocked.volumeMl!==r.volume_ml)throw new Error("pos_format_mismatch");packages.set(r.package_id,posPackageSchema.parse({packageId:r.package_id,...stocked}));}}
 await assertFreshPosRead(client,scope);
 return posWorkspaceSchema.parse({actorUserId,scope,permission:true,packages:[...packages.values()].sort((a,b)=>a.label.localeCompare(b.label)||a.packageId.localeCompare(b.packageId)),observations,events,links});}

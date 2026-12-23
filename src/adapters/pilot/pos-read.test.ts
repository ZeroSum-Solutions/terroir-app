import { describe,it,expect } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { actorUserId,scope,workspace,observation,event,id } from "@/domains/pilot/pos/fixtures.test-helper";
import { assertFreshPosRead,readPosWorkspace } from "./pos-read";
import { fakeDatabase } from "./pos-read.fake.test-helper";
const rawObservation={id:observation.id,owner_tenant_id:scope.tenantId,venue_id:scope.venueId,package_id:observation.packageId,source_system:observation.sourceSystem,source_event_id:observation.sourceEventId,source_revision:observation.sourceRevision,quantity_ml:150,financial_status:"sale",occurred_at:observation.occurredAt,recorded_at:observation.recordedAt,source_ref:observation.sourceRef,provenance:"manual",cost:999};
const lotId=id(40);const rawEvent={id:event.id,owner_tenant_id:scope.tenantId,venue_id:scope.venueId,bottle_id:event.bottleId,lot_id:lotId,event_kind:"pour",before_state:{remainingMl:600,cost:999},after_state:{remainingMl:450},occurred_at:event.occurredAt,reverses_event_id:null};
const historicalLot={id:lotId,owner_tenant_id:scope.tenantId,package_id:observation.packageId,origin_disposition_id:id(50),disposition:{id:id(50),owner_tenant_id:scope.tenantId,receipt_line_id:id(51),line:{id:id(51),owner_tenant_id:scope.tenantId,venue_id:scope.venueId,received_package_id:observation.packageId,receipt_id:id(52),receipt:{id:id(52),owner_tenant_id:scope.tenantId,venue_id:scope.venueId}}}};
const coveringGrant={actor_id:scope.actorId,tenant_id:scope.tenantId,tenant_kind:"business",scope_kind:"venue",venue_id:scope.venueId,can_reconcile_pos:true,revoked_at:null};
const tables:Record<string,Record<string,unknown>[]>={pilot_pos_observations:[rawObservation],pilot_pos_links:[],physical_stock_events:[rawEvent],stock_lots:[historicalLot],scope_grants:[coveringGrant],pilot_pour_comps:[],pilot_v1_approved_catalog:[{approval_id:id(41),business_id:scope.tenantId,venue_id:scope.venueId,package_id:observation.packageId,producer_name:"Producer",wine_name:"Wine",vintage_kind:"year",vintage_year:2021,volume_ml:750}]};
const now=new Date("2026-10-12T12:00:00Z");
/** This fake returns foreign rows despite the filters, so the row checks are what refuses them. */
function db(overrides:Record<string,Record<string,unknown>[]>={},failure?:{table:string;afterPage:number}){return fakeDatabase({...tables,...overrides},{unfiltered:Object.keys(tables),failure});}
const read=(client:ReceivingDb)=>readPosWorkspace(client,actorUserId,scope,null,now);
describe("scoped POS read projections",()=>{
 it("only projects approved formats, existing scoped pour IDs, immutable source rows, and no costs/private payloads",async()=>{const fake=db();const r=await read(fake.client);expect(r.packages).toEqual(workspace.packages);expect(r.observations).toEqual([observation]);expect(r.events).toEqual([event]);expect(fake.selects.join(",")).not.toContain("cost");expect(fake.selects.join(",")).not.toContain("canonical_payload");expect(JSON.stringify(r)).not.toContain("999");expect(fake.asked).toContainEqual(expect.objectContaining({table:"physical_stock_events",filters:expect.arrayContaining([`owner_tenant_id eq ${scope.tenantId}`])}));expect(fake.asked).toContainEqual(expect.objectContaining({table:"physical_stock_events",filters:expect.arrayContaining([`venue_id eq ${scope.venueId}`])}));});
 it("keeps later undo discrepancy on historical links, while excluding the pour from future matching",async()=>{const fake=db({physical_stock_events:[{...rawEvent,id:id(42),event_kind:"undo",before_state:{remainingMl:450},after_state:{remainingMl:600},reverses_event_id:event.id},rawEvent],pilot_pos_links:[{id:id(43),owner_tenant_id:scope.tenantId,venue_id:scope.venueId,observation_id:observation.id,physical_event_id:event.id,linked_at:"2026-10-11T12:00:00Z"}]});const r=await read(fake.client);expect(r.events[0].undone).toBe(true);expect(r.links).toHaveLength(1);});
 it("rejects foreign rows and duplicated external identities, avoiding fabricated or duplicated commercial progress",async()=>{for(const rows of [[{...rawObservation,owner_tenant_id:id(99)}],[rawObservation,{...rawObservation,id:id(44)}],[{...rawObservation,quantity_ml:1.5}]])await expect(read(db({pilot_pos_observations:rows}).client)).rejects.toThrow();});
 it("marks a pour recorded as given away and refuses a comp row it cannot trust",async()=>{
  const comp={id:id(60),owner_tenant_id:scope.tenantId,venue_id:scope.venueId,pour_event_id:event.id};
  const fake=db({pilot_pour_comps:[comp]});expect((await read(fake.client)).events).toEqual([{...event,comped:true}]);
  expect(fake.asked).toContainEqual({table:"pilot_pour_comps",filters:expect.arrayContaining([`owner_tenant_id eq ${scope.tenantId}`,`venue_id eq ${scope.venueId}`,"pour_event_id in"])});
  // A comp on a pour outside these dates belongs to another window, so it says nothing here.
  expect((await read(db({pilot_pour_comps:[{...comp,pour_event_id:id(98)}]}).client)).events).toEqual([event]);
  for(const rows of [[{...comp,venue_id:id(99)}],[comp,{...comp,id:id(61)}]])await expect(read(db({pilot_pour_comps:rows}).client)).rejects.toThrow();
  await expect(read(db({pilot_pour_comps:[comp]},{table:"pilot_pour_comps",afterPage:0}).client)).rejects.toThrow("pos_read_unavailable");
 });
 it("preserves historical pour package identity when all received bottles are opened, closed or retired",async()=>{
  // Source DTO regression, not executed receive/open/close proof: there is no
  // positive/current stock projection for this immutable receipt lot anymore.
  const fake=db();const r=await read(fake.client);expect(r.events).toEqual([event]);expect(r.packages).toEqual(workspace.packages);
  expect(fake.asked).toContainEqual(expect.objectContaining({table:"stock_lots",filters:expect.arrayContaining([`disposition.line.receipt.venue_id eq ${scope.venueId}`])}));expect(fake.selects.join(",")).not.toContain("identity_snapshot");expect(fake.selects.join(",")).not.toContain("source_ref,condition_note");
 });
 it("rejects inaccessible, foreign, mismatched and incomplete receipt lineage instead of guessing package identity",async()=>{
  for(const row of [{...historicalLot,owner_tenant_id:id(99)},{...historicalLot,origin_disposition_id:id(99)},{...historicalLot,disposition:{...historicalLot.disposition,line:{...historicalLot.disposition.line,venue_id:id(99)}}},{...historicalLot,disposition:null}])await expect(read(db({stock_lots:[row]}).client)).rejects.toThrow();
  await expect(read(db({stock_lots:[]}).client)).rejects.toThrow();
  await expect(read(db({scope_grants:[]}).client)).rejects.toThrow("pos_read_denied");
  await expect(read(db({scope_grants:[{...coveringGrant,can_reconcile_pos:false}]}).client)).rejects.toThrow("pos_read_denied");
 });
 it("tells sales access that is confirmed gone from access it couldn't look up",async()=>{
  for(const grants of [[],[{...coveringGrant,can_reconcile_pos:false}],[{...coveringGrant,venue_id:id(99)}]])await expect(assertFreshPosRead(db({scope_grants:grants}).client,scope)).rejects.toThrow("pos_read_denied");
  await expect(assertFreshPosRead(db({},{table:"scope_grants",afterPage:0}).client,scope)).rejects.toThrow("pos_access_unavailable");
  await expect(assertFreshPosRead(db({scope_grants:[{...coveringGrant,can_reconcile_pos:"yes"}]}).client,scope)).rejects.toThrow("pos_access_unavailable");
  await expect(assertFreshPosRead(db().client,scope)).resolves.toBeUndefined();
 });
 it("reads only the lots its pours came from, in short lists, and rejects duplicate and failed lot pages",async()=>{
  const rows=Array.from({length:1001},(_,n)=>({...historicalLot,id:id(1000+n)})),pours=rows.map((row,n)=>({...rawEvent,id:id(5000+n),lot_id:row.id}));const fake=db({stock_lots:[historicalLot,...rows],physical_stock_events:pours});expect((await read(fake.client)).events).toHaveLength(1001);expect(fake.calls.stock_lots).toBe(22);
  await expect(read(db({stock_lots:rows,physical_stock_events:pours},{table:"stock_lots",afterPage:1}).client)).rejects.toThrow("pos_history_unavailable");
  await expect(read(db({stock_lots:[historicalLot,historicalLot]}).client)).rejects.toThrow("pos_history_scope_mismatch");
 });
 it("offers a wine whose last bottle was just sold, because its sale is entered after the pour",async()=>{
  const fake=db();const r=await read(fake.client);expect(r.packages).toEqual(workspace.packages);expect(r.names).toBeUndefined();
  expect(fake.asked.map(a=>a.table)).not.toContain("receipt_lines");
 });
 it("offers every wine on a list longer than 1,000, and keeps wines with the same name apart by year",async()=>{
  const row=tables.pilot_v1_approved_catalog[0],list=[{...row,vintage_year:2020,approval_id:id(8000),package_id:id(8001)},...Array.from({length:1200},(_,n)=>({...row,approval_id:id(10_000+n),package_id:id(20_000+n),wine_name:`Wine ${n}`}))];
  const r=await read(db({pilot_v1_approved_catalog:[row,...list]}).client);expect(r.packages).toHaveLength(1202);
  expect(r.packages.filter(p=>p.label.startsWith("Producer · Wine · ")).map(p=>p.label)).toEqual(["Producer · Wine · 2020 · 750 ml","Producer · Wine · 2021 · 750 ml"]);
 });
 it("names a wine that left the list from its receipt, without offering it for a new sale",async()=>{
  const line=(n:number,extra={})=>({id:id(n),owner_tenant_id:scope.tenantId,venue_id:scope.venueId,received_package_id:observation.packageId,identity_snapshot:{package_id:observation.packageId,producer_name:"Producer",wine_name:"Wine",vintage_kind:"year",vintage_year:2021,volume_ml:750},...extra});
  const r=await read(db({pilot_v1_approved_catalog:[],receipt_lines:[line(51),line(53)]}).client);
  expect(r.packages).toEqual([]);expect(r.names).toEqual([{packageId:observation.packageId,label:"Producer · Wine · 2021 · 750 ml"}]);expect(r.events).toEqual([event]);
  await expect(read(db({pilot_v1_approved_catalog:[],receipt_lines:[line(51,{identity_snapshot:{...line(51).identity_snapshot,package_id:id(99)}})]}).client)).rejects.toThrow("pos_history_scope_mismatch");
  await expect(read(db({pilot_v1_approved_catalog:[],receipt_lines:[line(51)]},{table:"receipt_lines",afterPage:0}).client)).rejects.toThrow("pos_history_unavailable");
  expect((await read(db({pilot_v1_approved_catalog:[]}).client)).names).toBeUndefined();
 });
});

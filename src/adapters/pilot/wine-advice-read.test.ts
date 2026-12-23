import { describe,it,expect,vi } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { readAdviceCandidates } from "./wine-advice-read";
import { scope,candidate,id } from "@/domains/pilot/advice/fixtures.test-helper";
const identity={package_id:candidate.packageId,producer_name:candidate.producerName,wine_name:candidate.wineName,vintage_kind:candidate.vintageKind,vintage_year:candidate.vintageYear,volume_ml:750};
const lot={lot_id:id(20),custody_location_id:id(30),owner_tenant_id:scope.tenantId,venue_id:scope.venueId,package_id:candidate.packageId,package_count:2,posting_version:1,identity_snapshot:identity,cost:900};
const bottle={bottle_id:id(21),owner_tenant_id:scope.tenantId,venue_id:scope.venueId,package_id:candidate.packageId,status:"sealed",remaining_ml:750,identity_snapshot:identity,location_label:"private bin"};
type Row=Record<string,unknown>;
const grants=[{id:id(80)}];
/** Applies the equality filters it is sent, so a test sees what the database would really return. */
function db(lots:unknown[],bottles:unknown[],assertions:unknown[]=[]){const calls:string[][]=[];const filters:Record<string,[string,unknown][]>={};
 const read=(row:Row,column:string)=>row[column];
 const client={from:(table:string)=>{const values=(table==="stock_cellar"?lots:table==="pilot_stock_bottles"?bottles:table==="pilot_wine_fact_assertions"?assertions:table==="scope_grants"?grants:[]) as Row[];let keyset=false;const sent:[string,unknown][]=[];filters[table]=sent;
  const q={select:(columns:string)=>{calls.push([table,columns]);return q;},eq:(column:string,value:unknown)=>{sent.push([column,value]);return q;},is:vi.fn(()=>q),order:()=>q,range:()=>q,in:()=>q,gt:(column:string,value:unknown)=>{if(column==="remaining_ml")sent.push([`${column}>`,value]);else keyset=true;return q;},or:()=>{if(table!=="scope_grants")keyset=true;return q;},
   then:(resolve:(v:unknown)=>unknown)=>Promise.resolve({data:keyset?[]:values.filter(row=>table==="scope_grants"||sent.every(([column,value])=>column==="owner_tenant_id"||column==="venue_id"||(column.endsWith(">")?Number(read(row,column.slice(0,-1)))>Number(value):read(row,column)===value))),error:null}).then(resolve)};return q;}};
 return {client:client as unknown as ReceivingDb,calls,filters};}
describe("authorized cost-free advice stock",()=>{
 it("counts sealed lots once, includes only nonempty open bottles, and omits photos/cost/locations",async()=>{const {client,calls}=db([lot],[bottle,{...bottle,bottle_id:id(22),status:"open",remaining_ml:30},{...bottle,bottle_id:id(23),status:"closed",remaining_ml:0}]);const result=await readAdviceCandidates(client,scope);expect(result).toHaveLength(1);expect(result[0]).toMatchObject({sealedPackages:2,openBottles:1,evidence:[]});expect(JSON.stringify(result)).not.toContain("private bin");expect(JSON.stringify(calls)).not.toContain("cost");expect(JSON.stringify(calls)).not.toContain("location_label");});
 it("keeps reading when a hosted row cap returns pages shorter than 1000",async()=>{let page=0;const pages=[[1001,1002],[1003]].map(ids=>ids.map(n=>({...lot,custody_location_id:id(n),package_count:1})));
  // A read without a cursor is a fresh one, so it starts at the first page again.
  const client={from:(table:string)=>{let next=false;const q={select:()=>q,eq:()=>q,is:()=>q,order:()=>q,range:()=>q,in:()=>q,gt:()=>q,or:()=>{next=true;return q;},then:(resolve:(v:unknown)=>unknown)=>Promise.resolve({data:table==="scope_grants"?grants:table==="stock_cellar"?(pages[page=next?page+1:0]??[]):[],error:null}).then(resolve)};return q;}} as unknown as ReceivingDb;
  expect((await readAdviceCandidates(client,scope))[0].sealedPackages).toBe(3);});
 it("adds distinct confirmed locations of the same lot without treating them as duplicate stock",async()=>{const r=await readAdviceCandidates(db([lot,{...lot,custody_location_id:id(31),package_count:1}],[]).client,scope);expect(r[0].sealedPackages).toBe(3);expect(JSON.stringify(r)).not.toContain(id(30));});
 it("keeps remaining locations of one lot across a full cursor page and rejects invalid secondary cursors",async()=>{
  for(const malformed of [false,true]){const orders:string[]=[];const predicates:string[]=[];let page=0;const rows=Array.from({length:1000},(_,i)=>({...lot,custody_location_id:id(1000+i),package_count:1}));if(malformed)rows[999].custody_location_id="untrusted cursor";
   const client={from:(table:string)=>{let next=false;const q={select:()=>q,eq:()=>q,is:()=>q,order:(key:string)=>{if(table==="stock_cellar")orders.push(key);return q;},range:()=>q,in:()=>q,gt:()=>q,or:(filter:string)=>{if(table==="scope_grants")return q;next=true;predicates.push(filter);return q;},then:(resolve:(v:unknown)=>unknown)=>Promise.resolve({data:table==="scope_grants"?grants:table!=="stock_cellar"?[]:(page=next?page+1:0)===0?rows:page===1?[{...lot,custody_location_id:id(2000),package_count:1}]:[],error:null}).then(resolve)};return q;}} as unknown as ReceivingDb;
   if(malformed){await expect(readAdviceCandidates(client,scope)).rejects.toThrow();expect(predicates).toEqual([]);}else{const r=await readAdviceCandidates(client,scope);expect(r[0].sealedPackages).toBe(1001);expect(orders.slice(0,2)).toEqual(["lot_id","custody_location_id"]);const cursors=[`lot_id.gt.${lot.lot_id},and(lot_id.eq.${lot.lot_id},custody_location_id.gt.${id(1999)})`,`lot_id.gt.${lot.lot_id},and(lot_id.eq.${lot.lot_id},custody_location_id.gt.${id(2000)})`];expect(predicates).toEqual(cursors);}
  }
 });
 it("rejects foreign, duplicate or mismatched identity data rather than supplying model candidates",async()=>{for(const row of [{...lot,owner_tenant_id:id(99)},{...lot,venue_id:null},{...lot,package_count:1.2}]){const {client}=db([row],[]);await expect(readAdviceCandidates(client,scope)).rejects.toThrow();}await expect(readAdviceCandidates(db([lot,lot],[]).client,scope)).rejects.toThrow();await expect(readAdviceCandidates(db([],[{...bottle,status:"open",package_id:id(99)}]).client,scope)).rejects.toThrow();});
 it("asks only for open bottles with wine left, so finished bottles never reach the row limit and sealed counts stay the same",async()=>{
  const closed=Array.from({length:10_001},(_,i)=>({...bottle,bottle_id:id(5000+i),status:"closed",remaining_ml:0}));
  const empty=Array.from({length:10_001},(_,i)=>({...bottle,bottle_id:id(20_000+i),status:"open",remaining_ml:0}));
  const {client,filters}=db([lot],[...closed,...empty,bottle,{...bottle,bottle_id:id(22),status:"open",remaining_ml:30}]);
  expect((await readAdviceCandidates(client,scope))[0]).toMatchObject({sealedPackages:2,openBottles:1});
  expect(filters.pilot_stock_bottles).toEqual([["owner_tenant_id",scope.tenantId],["venue_id",scope.venueId],["status","open"],["remaining_ml>",0]]);
  expect(filters.stock_cellar).toEqual([["owner_tenant_id",scope.tenantId],["venue_id",scope.venueId]]);
  expect(filters.stock_balances).toEqual([["owner_tenant_id",scope.tenantId],["account.location.venue_id",scope.venueId]]);
 });
 it("reads no facts for a check that only needs the counts",async()=>{
  const {client,calls}=db([lot],[]);
  expect(await readAdviceCandidates(client,scope,candidate.packageId,{withFacts:false})).toMatchObject([{sealedPackages:2,evidence:[]}]);
  expect(calls.map(([table])=>table)).not.toContain("pilot_wine_fact_assertions");
 });
 it("limits every read to one wine for a recheck and refuses any other wine that comes back",async()=>{
  const other={...identity,package_id:id(99),wine_name:"Another wine"};
  const {client,filters}=db([lot,{...lot,lot_id:id(24),package_id:id(99),identity_snapshot:other}],[{...bottle,status:"open"},{...bottle,bottle_id:id(25),status:"open",package_id:id(99),identity_snapshot:other}]);
  const result=await readAdviceCandidates(client,scope,candidate.packageId);
  expect(result).toHaveLength(1);expect(result[0]).toMatchObject({packageId:candidate.packageId,sealedPackages:2,openBottles:1});
  expect(filters.stock_cellar).toContainEqual(["package_id",candidate.packageId]);
  expect(filters.pilot_stock_bottles).toContainEqual(["package_id",candidate.packageId]);
  expect(filters.stock_balances).toContainEqual(["lot.package_id",candidate.packageId]);
  expect(filters.pilot_wine_fact_assertions).toContainEqual(["package_id",candidate.packageId]);
  const unfiltered={from:(table:string)=>{let next=false;const q={select:()=>q,eq:()=>q,is:()=>q,order:()=>q,range:()=>q,in:()=>q,gt:()=>q,or:()=>{next=true;return q;},then:(resolve:(v:unknown)=>unknown)=>Promise.resolve({data:table==="scope_grants"?grants:table==="stock_cellar"&&!next?[{...lot,identity_snapshot:other}]:[],error:null}).then(resolve)};return q;}} as unknown as ReceivingDb;
  await expect(readAdviceCandidates(unfiltered,scope,candidate.packageId)).rejects.toThrow("advice_identity_mismatch");
  await expect(readAdviceCandidates(client,scope,"not-a-package")).rejects.toThrow();
 });
});

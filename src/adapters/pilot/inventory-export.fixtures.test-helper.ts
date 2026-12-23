import { vi } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { LIVE_BOTTLES_MISSING } from "./stock-query/stock-venue.test-helper";
import { exportWorkspace, exportPlaces, rawBottle, rawBalance, rawPlace, id, scope } from "@/domains/custody/inventory-export.fixtures.test-helper";
export function inventoryDb(overrides: Record<string, unknown[][]> = {}) {
  const data=exportWorkspace(), calls: unknown[][]=[];
  const defaults: Record<string, unknown[][]> = {
    scope_grants: [[{ actor_id: scope.actorId, tenant_id: scope.tenantId, tenant_kind:"business",scope_kind:"venue",venue_id:scope.venueId,role_label:"staff",can_view_catalog:true,revoked_at:null }]],
    tenants: [[{id:scope.tenantId,name:"Business"}]], venues:[[{id:scope.venueId,business_id:scope.tenantId,name:"Venue"}]],
    pilot_stock_bottles: [data.bottles.map(rawBottle)], stock_balances:[data.lots.map(rawBalance)], custody_locations:[exportPlaces.map(rawPlace)],
  };
  const tables={...defaults,...overrides}, counters:Record<string,number>={};
  const getUser=vi.fn().mockResolvedValue({data:{user:{id:id(90)}},error:null}), rpc=vi.fn(()=>{throw new Error("NO_WRITER");});
  // The live bottle read (0186) is a read and is not in this database, so the reader uses the view. Any other call is a writer.
  const call=(fn:string)=>fn==="pilot_stock_live_bottles"?Promise.resolve({data:null,error:LIVE_BOTTLES_MISSING}):(rpc as (name:string)=>unknown)(fn);
  const client={auth:{getUser},rpc:call,from:(table:string)=>{
    calls.push([table,"from"]);const q:Record<string,unknown>={};let keyset=false;
    for(const method of ["select","eq","is","gte","gt","or","order","range","in"])q[method]=(...args:unknown[])=>{calls.push([table,method,...args]);if(method==="gt"||method==="or")keyset=true;return q;};
    q.then=(resolve:(v:unknown)=>unknown)=>{const pages=tables[table];if(!pages)throw new Error(`UNEXPECTED_TABLE_${table}`);
      if(!keyset&&["pilot_stock_bottles","stock_balances","custody_locations"].includes(table))counters[table]=0;const page=counters[table]??0;counters[table]=page+1;const rows=keyset&&page>=pages.length&&["pilot_stock_bottles","stock_balances","custody_locations"].includes(table)?[]:pages[Math.min(page,pages.length-1)];return Promise.resolve({data:rows,error:null}).then(resolve);};
    return q;
  }} as unknown as ReceivingDb;
  return {client,calls,getUser,rpc};
}

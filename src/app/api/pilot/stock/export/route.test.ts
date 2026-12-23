// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inventoryDb } from "@/adapters/pilot/inventory-export.fixtures.test-helper";
import { exportLot, rawBalance, id, scope } from "@/domains/custody/inventory-export.fixtures.test-helper";
import { EXPORT_TOO_LARGE_MESSAGE } from "@/domains/custody/stock-read";
import { GET } from "./route";
const mock=vi.hoisted(()=>({create:vi.fn(),stock:vi.fn()}));
vi.mock("@/adapters/pilot/physical-stock",async importOriginal=>{const actual=await importOriginal<typeof import("@/adapters/pilot/physical-stock")>();mock.stock.mockImplementation(actual.readPhysicalStock);return{...actual,readPhysicalStock:mock.stock};});
vi.mock("@/lib/supabase/server",()=>({createClient:mock.create}));
const overCap=()=>({pilot_stock_bottles:[[]],stock_balances:Array.from({length:11},(_,page)=>Array.from({length:page===10?1:1000},(_,n)=>rawBalance(exportLot(id(21),1,id(1000+page*1000+n)))))});
const request=(headers?:HeadersInit)=>new Request(`http://localhost/api/pilot/stock/export?businessId=${scope.tenantId}&venueId=${scope.venueId}`,{headers});
beforeEach(()=>vi.clearAllMocks());
describe("GET actual scoped venue inventory CSV orchestration",()=>{
  it("freshly authenticates before and after full reads, exports only safe data and never invokes a writer",async()=>{
    const db=inventoryDb();mock.create.mockResolvedValue(db.client);const response=await GET(request({"X-Terroir-Actor-User":id(90)})),csv=await response.text();
    expect(response.status).toBe(200);expect(response.headers.get("Cache-Control")).toBe("private, no-store");expect(response.headers.get("Vary")).toBe("Cookie");
    expect(response.headers.get("Content-Disposition")).toMatch(new RegExp(`attachment; filename="terroir-inventory-${scope.venueId}-[0-9]{8}T[0-9]{6}Z.csv"`));
    expect(response.headers.get("X-Terroir-Export-Rows")).toBe("5");expect(response.headers.get("X-Terroir-Export-Consistency")).toBe("multiquery");
    expect(csv).toContain('"sealed_remainder"');expect(csv).not.toMatch(/SECRET_|private_cost|unit_cost|photo_url|source_ref|operation_key/);
    expect(db.getUser).toHaveBeenCalledTimes(2);expect(db.calls.filter(c=>c[0]==="scope_grants"&&c[1]==="from")).toHaveLength(2);expect(db.rpc).not.toHaveBeenCalled();
    expect(db.calls.every(c=>["from","select","eq","is","gte","gt","or","order","range","in"].includes(String(c[1])))).toBe(true);
  });
  it("denies initial signed-out, missing, foreign and wrong-account requests before inventory data reads",async()=>{
    let db=inventoryDb();db.getUser.mockResolvedValue({data:{user:null},error:null});mock.create.mockResolvedValue(db.client);expect((await GET(request())).status).toBe(401);expect(db.calls).toHaveLength(0);
    db=inventoryDb({scope_grants:[[]]});mock.create.mockResolvedValue(db.client);expect((await GET(request())).status).toBe(403);expect(db.calls.some(c=>c[0]==="pilot_stock_bottles")).toBe(false);
    db=inventoryDb();mock.create.mockResolvedValue(db.client);const foreign=await GET(new Request(`http://localhost/api/pilot/stock/export?businessId=${scope.tenantId}&venueId=${id(99)}`));expect(foreign.status).toBe(403);
    expect((await GET(request({"X-Terroir-Actor-User":id(91)}))).status).toBe(403);expect(db.calls.some(c=>c[0]==="pilot_stock_bottles")).toBe(false);
  });
  it("refuses final authority revocation or actor change after the full read without returning a CSV",async()=>{
    const seed=inventoryDb();mock.create.mockResolvedValue(seed.client);await GET(request());
    const grant={actor_id:scope.actorId,tenant_id:scope.tenantId,tenant_kind:"business",scope_kind:"venue",venue_id:scope.venueId,role_label:"staff",can_view_catalog:true,revoked_at:null};
    const revoked=inventoryDb({scope_grants:[[grant],[]]});mock.create.mockResolvedValue(revoked.client);let response=await GET(request());expect(response.status).toBe(403);expect(response.headers.get("Content-Type")).not.toContain("text/csv");expect(response.headers.get("Content-Disposition")).toBeNull();
    const switched=inventoryDb();switched.getUser.mockResolvedValueOnce({data:{user:{id:id(90)}},error:null}).mockResolvedValueOnce({data:{user:{id:id(91)}},error:null});mock.create.mockResolvedValue(switched.client);response=await GET(request());expect(response.status).toBe(403);expect(response.headers.get("Content-Disposition")).toBeNull();
  });
  it("refuses negative remainder, and foreign source rows without a partial file",async()=>{
    const cases: Array<Record<string, unknown[][]>> = [{stock_balances:[[rawBalance(exportLot(id(21),0)),rawBalance(exportLot(id(22),1))]]},
      {stock_balances:[[{...rawBalance(),owner_tenant_id:id(99)}]]}];
    for(const tables of cases){const db=inventoryDb(tables);mock.create.mockResolvedValue(db.client);const response=await GET(request());expect(response.status).toBe(503);expect(response.headers.get("Content-Disposition")).toBeNull();expect(await response.text()).not.toMatch(/SECRET_|private_cost/);expect(db.rpc).not.toHaveBeenCalled();}
  });
  it("says a venue past the cap is too large for one list, with no file and nothing about the venue",async()=>{
    const db=inventoryDb(overCap());mock.create.mockResolvedValue(db.client);const response=await GET(request());
    expect(response.status).toBe(413);expect(response.headers.get("Cache-Control")).toBe("no-store");expect(response.headers.get("Content-Disposition")).toBeNull();
    expect(await response.json()).toEqual({code:"stock_too_large",message:EXPORT_TOO_LARGE_MESSAGE});expect(db.getUser).toHaveBeenCalledTimes(2);expect(db.rpc).not.toHaveBeenCalled();
  });
  it("answers lost access, not the size, when both happen during the read",async()=>{
    const db=inventoryDb(overCap());db.getUser.mockResolvedValueOnce({data:{user:{id:id(90)}},error:null}).mockResolvedValueOnce({data:{user:{id:id(91)}},error:null});mock.create.mockResolvedValue(db.client);
    const response=await GET(request());expect(response.status).toBe(403);expect(await response.text()).not.toContain("stock_too_large");
  });
  it("refuses with no file when the stock read reports an inconsistent bottle/balance pair",async()=>{
    const db=inventoryDb();mock.create.mockResolvedValue(db.client);mock.stock.mockRejectedValueOnce(new Error("stock_read_inconsistent"));
    const response=await GET(request());expect(response.status).toBe(503);expect(response.headers.get("Content-Disposition")).toBeNull();expect(response.headers.get("Content-Type")).not.toMatch(/csv/);expect(db.rpc).not.toHaveBeenCalled();
  });
});

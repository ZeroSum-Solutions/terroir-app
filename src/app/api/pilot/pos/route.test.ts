import { describe,it,expect,vi,beforeEach } from "vitest";
import { actorUserId,scope,observe,link,receipt,linkReceipt,workspace,id } from "@/domains/pilot/pos/fixtures.test-helper";
const mocks=vi.hoisted(()=>({context:vi.fn(),read:vi.fn(),commit:vi.fn(),version:vi.fn(),fresh:vi.fn()}));vi.mock("@/adapters/pilot/pos-context",()=>({posContext:mocks.context}));vi.mock("@/adapters/pilot/pos-read",()=>({readPosWorkspace:mocks.read,assertFreshPosRead:mocks.fresh}));vi.mock("@/adapters/pilot/pos-ledger",()=>({commitPos:mocks.commit}));
vi.mock("@/adapters/pilot/pos-read-link",()=>({assertOneSaleVersion:mocks.version}));
import { GET,POST } from "./route";
import { PosWindowTooLarge } from "@/adapters/pilot/pos-window-read";
import { StockTooLargeError } from "@/domains/custody/stock-read";
function request(body:unknown=observe){return new Request(`http://localhost/api/pilot/pos?businessId=${scope.tenantId}&venueId=${scope.venueId}`,{method:"POST",body:JSON.stringify(body)});}
beforeEach(()=>{vi.clearAllMocks();mocks.context.mockResolvedValue({kind:"resolved",client:{},actorUserId,scope,permission:true});mocks.read.mockResolvedValue(workspace);mocks.commit.mockResolvedValue(receipt);mocks.fresh.mockResolvedValue(undefined);});
describe("business POS admission",()=>{
 it("returns permission false and no data for unassigned access, never consulting commercial tables",async()=>{mocks.context.mockResolvedValue({kind:"resolved",client:{},actorUserId,scope,permission:false});const r=await GET(request());expect(await r.json()).toEqual({actorUserId,scope,permission:false,packages:[],observations:[],events:[],links:[]});expect(r.headers.get("cache-control")).toBe("no-store");expect((await POST(request())).status).toBe(403);expect(mocks.read).not.toHaveBeenCalled();expect(mocks.commit).not.toHaveBeenCalled();});
 it("authenticates before reads/writes and binds actual actor/scope despite client presentation",async()=>{mocks.context.mockResolvedValueOnce({kind:"response",response:Response.json({}, {status:401})});expect((await GET(request())).status).toBe(401);expect(mocks.read).not.toHaveBeenCalled();for(const r of [{...observe,actorUserId:id(99)},{...observe,scope:{...scope,actorId:actorUserId}},{...observe,scope:{...scope,venueId:id(99)}}])expect((await POST(request(r))).status).toBe(403);expect(mocks.commit).not.toHaveBeenCalled();});
 it("commits one canonical command and echoes exact payload; link creates no physical operation",async()=>{expect(await(await POST(request())).json()).toEqual({actorUserId,scope,canonicalRequest:JSON.stringify(observe),receipt});expect(mocks.commit).toHaveBeenCalledWith({},observe);mocks.commit.mockResolvedValue(linkReceipt);expect(await(await POST(request(link))).json()).toMatchObject({receipt:{stockEffect:"none",action:"link",physicalEventId:workspace.events[0].id}});expect(mocks.commit).toHaveBeenCalledTimes(2);});
 it("rejects future/synthetic/malformed observations and streaming requests above 16KiB before writing",async()=>{for(const command of [{...observe.command,occurredAt:"2200-01-01T00:00:00Z"},{...observe.command,provenance:"synthetic",sourceSystem:"synthetic_toast"},{...observe.command,quantityMl:1.5}])expect((await POST(request({...observe,command}))).status).toBe(400);expect((await POST(new Request("http://localhost/api/pilot/pos",{method:"POST",body:"x".repeat(16385)}))).status).toBe(413);expect(mocks.commit).not.toHaveBeenCalled();});
 it("says plainly that a read too large can't be shown, and keeps 503 for a failure",async()=>{
  const get=()=>GET(new Request(`http://localhost/api/pilot/pos?businessId=${scope.tenantId}&venueId=${scope.venueId}`));
  for(const error of [new StockTooLargeError(),new PosWindowTooLarge("pos_read_too_large")]){mocks.read.mockRejectedValueOnce(error);const r=await get();expect(r.status).toBe(413);expect(await r.json()).toEqual({message:expect.stringContaining("Trying again won’t help"),actorUserId,scope});}
  mocks.read.mockRejectedValueOnce(new Error("pos_read_unavailable"));expect((await get()).status).toBe(503);
 });
 it("answers 403 once sales access is confirmed gone during a read, also one that is too large",async()=>{
  const gone=new Error("pos_read_denied");mocks.read.mockRejectedValueOnce(gone);const answers=[await GET(request())];
  for(const error of [new StockTooLargeError(),new PosWindowTooLarge("pos_read_too_large")]){mocks.read.mockRejectedValueOnce(error);mocks.fresh.mockRejectedValueOnce(gone);answers.push(await GET(request()));expect(mocks.fresh).toHaveBeenLastCalledWith({},scope);}
  for(const r of answers){expect(r.status).toBe(403);expect(r.headers.get("cache-control")).toBe("no-store");expect(await r.text()).not.toContain(actorUserId);}
 });
 it("doesn't call a failed access lookup a refusal, and names nobody as allowed",async()=>{
  const failed=new Error("pos_access_unavailable");mocks.read.mockRejectedValueOnce(failed);expect((await GET(request())).status).toBe(503);
  for(const error of [new StockTooLargeError(),new PosWindowTooLarge("pos_read_too_large")]){
   mocks.read.mockRejectedValueOnce(error);mocks.fresh.mockRejectedValueOnce(failed);const r=await GET(request());
   expect(r.status).toBe(413);expect(await r.json()).toEqual({message:expect.stringContaining("Trying again won’t help")});
  }
 });
 it("passes an older period to the read, refuses a bad one, and names the test file tools only when they are on",async()=>{
  const get=(query="")=>GET(new Request(`http://localhost/api/pilot/pos?businessId=${scope.tenantId}&venueId=${scope.venueId}${query}`));
  expect(await(await get()).json()).toEqual(workspace);expect(mocks.read).toHaveBeenLastCalledWith({},actorUserId,scope,null);
  await get("&until=2026-01-01T00:00:00.000Z");expect(mocks.read).toHaveBeenLastCalledWith({},actorUserId,scope,"2026-01-01T00:00:00.000Z");
  mocks.read.mockClear();const bad=await get("&until=soon");expect(bad.status).toBe(400);expect(mocks.read).not.toHaveBeenCalled();
  vi.stubEnv("TERROIR_AGENT_MODEL","guided-demo");vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","http://127.0.0.1:54321");
  try{expect(await(await get()).json()).toEqual({...workspace,testFiles:true});}finally{vi.unstubAllEnvs();}
 });
 it("refuses a match whose sale changed, keeps an unreadable one unconfirmed, and writes neither",async()=>{
  mocks.version.mockRejectedValueOnce(new Error("pos_rejected"));const refused=await POST(request(link));expect(refused.status).toBe(409);expect(await refused.json()).toEqual({code:"pos_rejected"});
  mocks.version.mockRejectedValueOnce(new Error("pos_uncertain"));expect((await POST(request(link))).status).toBe(503);
  expect(mocks.commit).not.toHaveBeenCalled();expect(mocks.version).toHaveBeenLastCalledWith({},link);
 });
});

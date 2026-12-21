// @vitest-environment node
import { createHash } from "node:crypto";
import sharp from "sharp";
import { beforeAll,beforeEach,describe,it,expect,vi } from "vitest";
const mocks=vi.hoisted(()=>({createClient:vi.fn(),scope:vi.fn()}));
vi.mock("@/lib/supabase/server",()=>({createClient:mocks.createClient}));
vi.mock("@/lib/pilot/collection-scope",()=>({resolvePersonalScope:mocks.scope}));
import { POST } from "./route";
import { canonicalCollectionRequest,collectionRequestSchema } from "@/domains/pilot/collection/contract";
const id=(n:number)=>`00000000-0000-0000-0000-${n.toString().padStart(12,"0")}`;
let bytes:Buffer;beforeAll(async()=>{bytes=await sharp({create:{width:2,height:2,channels:3,background:"#800020"}}).png().toBuffer();});
const rpc=vi.fn(),storage=vi.fn();beforeEach(()=>{vi.clearAllMocks();mocks.createClient.mockResolvedValue({rpc,storage:{from:storage}});mocks.scope.mockResolvedValue({kind:"resolved",actorUserId:id(1),actorId:id(2),context:{tenantId:id(3),tenantName:"Private"}});});
function operation(content=bytes){return collectionRequestSchema.parse({version:1,actorUserId:id(1),scope:{actorId:id(2),tenantId:id(3)},operationKey:id(4),command:{version:1,kind:"photo",bottleId:id(5),objectPath:`${id(3)}/${id(5)}/${id(4)}.png`,sha256:createHash("sha256").update(content).digest("hex"),mimeType:"image/png",byteSize:content.length,capturedAt:"2026-10-11T12:00:00Z",semantics:"exact_bottle",rights:"owner-created"}});}
function request(content=bytes){const form=new FormData();form.set("operation",JSON.stringify(operation(content)));form.set("photo",new File([Uint8Array.from(content).buffer],"bottle.png",{type:"image/png"}));return new Request(`http://localhost/api/pilot/collection/photo?tenantId=${id(3)}`,{method:"POST",body:form,headers:{"X-Terroir-Photo-Mode":"validate"}});}
describe("read-only photo preflight",()=>{
 it("fully decodes and matches the original payload without uploading or invoking the ledger",async()=>{const response=await POST(request());expect(response.status).toBe(200);expect(await response.json()).toEqual({validated:true,canonicalRequest:canonicalCollectionRequest(operation())});expect(storage).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalled();expect(response.headers.get("cache-control")).toContain("no-store");});
 it("refuses malformed bytes before any storage or stock writer",async()=>{const response=await POST(request(Buffer.from("<svg>wrong bytes</svg>")));expect(response.status).toBe(422);expect(storage).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalled();});
 it("returns 422 for a corrupt bitmap in validation mode",async()=>{const corrupt=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=","base64");expect((await POST(request(corrupt))).status).toBe(422);expect(storage).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalled();});
 it("returns 400 for malformed JSON or multipart syntax and 408 for body timeouts",async()=>{
  const badMultipart=new Request(`http://localhost/api/pilot/collection/photo?tenantId=${id(3)}`,{method:"POST",body:"not-a-multipart-body",headers:{"Content-Type":"multipart/form-data; boundary=missing"}});
  expect((await POST(badMultipart)).status).toBe(400);
  const badOpForm=new FormData();badOpForm.set("operation","{bad-json");badOpForm.set("photo",new File([Uint8Array.from(bytes).buffer],"bottle.png",{type:"image/png"}));
  expect((await POST(new Request(`http://localhost/api/pilot/collection/photo?tenantId=${id(3)}`,{method:"POST",body:badOpForm,headers:{"X-Terroir-Photo-Mode":"validate"}}))).status).toBe(400);
  const badJsonBody=new Request(`http://localhost/api/pilot/collection/photo?tenantId=${id(3)}`,{method:"POST",body:"{bad",headers:{"Content-Type":"application/json"}});
  expect((await POST(badJsonBody)).status).toBe(400);
  vi.useFakeTimers();
  try{const stalled=new Request(`http://localhost/api/pilot/collection/photo?tenantId=${id(3)}`,{method:"POST",body:new ReadableStream<Uint8Array>({}),headers:{"Content-Type":"application/json"},duplex:"half"} as RequestInit);const outcome=POST(stalled);await vi.advanceTimersByTimeAsync(30000);expect((await outcome).status).toBe(408);}finally{vi.useRealTimers();}
  expect(storage).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalled();
 });
 it("preserves 413 for oversized bodies",async()=>{const tooBig=new Request(`http://localhost/api/pilot/collection/photo?tenantId=${id(3)}`,{method:"POST",body:new Uint8Array(10485760+20001)});expect((await POST(tooBig)).status).toBe(413);expect(storage).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalled();});
 it("checks the owner before parsing image data",async()=>{mocks.scope.mockResolvedValue({kind:"response",response:Response.json({message:"denied"},{status:403})});expect((await POST(request())).status).toBe(403);expect(storage).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalled();});
});

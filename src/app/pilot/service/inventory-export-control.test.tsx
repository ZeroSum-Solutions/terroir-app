import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceClient } from "./service-client";
import { exportWorkspace } from "@/domains/custody/inventory-export.fixtures.test-helper";
import { EXPORT_TOO_LARGE_MESSAGE } from "@/domains/custody/stock-read";
import { InventoryExportControl } from "./inventory-export-control";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
vi.mock("motion/react",()=>({motion:Object.fromEntries(["button","section","span"].map(tag=>[tag,(props:Record<string,unknown>)=>{const {children,whileTap:_tap,transition:_transition,initial:_initial,layout:_layout,layoutDependency:_dependency,animate:_animate,layoutId:_layoutId,...dom}=props;return createElement(tag,dom,children as ReactNode);}]))}));
const roots:Root[]=[];let urls:ReturnType<typeof vi.fn<(obj: Blob | MediaSource) => string>>,revoke:ReturnType<typeof vi.fn<(url: string) => void>>,click:ReturnType<typeof vi.fn<(download: string, href: string) => void>>;
beforeEach(()=>{
 (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
 urls=vi.fn<(obj: Blob | MediaSource) => string>(()=>"blob:synthetic-inventory");revoke=vi.fn<(url: string) => void>();click=vi.fn<(download: string, href: string) => void>();
 const Original=URL;vi.stubGlobal("URL",class extends Original {static createObjectURL=urls;static revokeObjectURL=revoke;});
 vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(function(this: HTMLAnchorElement){click(this.download,this.href);});
 vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});
});
afterEach(async()=>{for(const root of roots.splice(0))await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
function response(headers:Record<string,string>={}) {return new Response('"format_version"\r\n"1"\r\n',{headers:{"Content-Type":"text/csv; charset=utf-8","Cache-Control":"private, no-store",
 "Content-Disposition":`attachment; filename="terroir-inventory-${scope.venueId}-20261015T060003Z.csv"`,"X-Terroir-Export-Actor":id(90),"X-Terroir-Export-Ledger-Actor":scope.actorId,"X-Terroir-Export-Tenant":scope.tenantId,"X-Terroir-Export-Venue":scope.venueId,
 "X-Terroir-Export-Started":"2026-10-15T06:00:00.000Z","X-Terroir-Export-Completed":"2026-10-15T06:00:03.000Z","X-Terroir-Export-Consistency":"multiquery","X-Terroir-Export-Rows":"5",...headers}});}
async function mount(){const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);await act(async()=>root.render(<InventoryExportControl actorUserId={id(90)} scope={scope} venueName="Long venue name that wraps"/>));return {container,root};}
async function press(container:HTMLElement){await act(async()=>container.querySelector<HTMLButtonElement>("button")!.click());}
describe("explicit private inventory download control",()=>{
 it("fetches only after explicit click and downloads a fresh scoped dated blob with observable window",async()=>{
  const fetcher=vi.fn().mockResolvedValue(response());vi.stubGlobal("fetch",fetcher);const {container}=await mount();expect(fetcher).not.toHaveBeenCalled();
  await press(container);expect(fetcher).toHaveBeenCalledTimes(1);expect(fetcher.mock.calls[0][0]).toContain(`/api/pilot/stock/export?businessId=${scope.tenantId}&venueId=${scope.venueId}`);
  expect(fetcher.mock.calls[0][1]).toMatchObject({method:"GET",cache:"no-store",headers:{"X-Terroir-Actor-User":id(90)}});expect(click).toHaveBeenCalledWith(`terroir-inventory-${scope.venueId}-20261015T060003Z.csv`,"blob:synthetic-inventory");
  expect(revoke).toHaveBeenCalledWith("blob:synthetic-inventory");expect(container.textContent).toContain("5 rows, stock as of ");expect(container.textContent).not.toContain("2026-10-15T");expect(container.querySelector("a")).toBeNull();
 });
 it("mounts in the actual Service flow and makes its own fresh read without submitting stock",async()=>{
  const fetcher=vi.fn(async(input:string)=>input.startsWith("/api/pilot/stock/export")?response():input.startsWith("/api/pilot/stock?")?Response.json(exportWorkspace()):new Response("denied",{status:403}));
  vi.stubGlobal("fetch",fetcher);const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);
  await act(async()=>root.render(<ServiceClient initialScope={{businessId:scope.tenantId,venueId:scope.venueId}}/>));
  const control=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent==="Download stock list");expect(control).toBeDefined();
  await act(async()=>control!.click());expect(click).toHaveBeenCalledTimes(1);expect(fetcher.mock.calls.filter(c=>c[0].startsWith("/api/pilot/stock/export"))).toHaveLength(1);
  expect(fetcher.mock.calls.some(c=>c[0].startsWith("/api/pilot/service"))).toBe(false);
 });
 it("prevents duplicate requests while busy and suppresses late files after exact scope/account change",async()=>{
  let resolve!:(value:Response)=>void;const fetcher=vi.fn(()=>new Promise<Response>(done=>{resolve=done;}));vi.stubGlobal("fetch",fetcher);const {container,root}=await mount();
  await press(container);expect(container.querySelector<HTMLButtonElement>("button")!.disabled).toBe(true);await press(container);expect(fetcher).toHaveBeenCalledTimes(1);
  await act(async()=>root.render(<InventoryExportControl actorUserId={id(91)} scope={{...scope,venueId:id(99)}} venueName="Other"/>));await act(async()=>resolve(response()));expect(click).not.toHaveBeenCalled();expect(urls).not.toHaveBeenCalled();expect(container.textContent).not.toContain("5 rows");
 });
 it("suppresses a late response body after session invalidation",async()=>{
  const file=response();let finish!:(b:Blob)=>void;vi.spyOn(file,"blob").mockImplementation(()=>new Promise<Blob>(done=>{finish=done;}));vi.stubGlobal("fetch",vi.fn().mockResolvedValue(file));const {container}=await mount();await press(container);
  await act(async()=>window.dispatchEvent(new Event("terroir:session-changed")));await act(async()=>finish(new Blob(["late"])));expect(click).not.toHaveBeenCalled();expect(container.textContent).toContain("You signed in or out");
 });
 it("says a list past the size limit can't be made, without telling the person to try again",async()=>{
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({code:"stock_too_large",message:EXPORT_TOO_LARGE_MESSAGE},{status:413})));const {container}=await mount();await press(container);
  expect(container.textContent).toContain(EXPORT_TOO_LARGE_MESSAGE);expect(container.textContent).not.toContain("Try again.");expect(click).not.toHaveBeenCalled();
 });
 it("downloads no partial file for denied, wrong-scope, malformed, backwards-window or unavailable responses",async()=>{
  for(const result of [new Response("denied",{status:403}),new Response("unavailable",{status:503}),response({"X-Terroir-Export-Venue":id(99)}),response({"X-Terroir-Export-Actor":id(91)}),response({"Content-Type":"text/html"}),response({"X-Terroir-Export-Completed":"2026-10-15T05:00:00.000Z"}),response({"X-Terroir-Export-Rows":"100001"}),response({"Content-Disposition":'attachment; filename="../../private.csv"'})]){
   vi.stubGlobal("fetch",vi.fn().mockResolvedValue(result));const {container}=await mount();await press(container);expect(container.textContent).toContain("Nothing was saved");
  }expect(click).not.toHaveBeenCalled();expect(urls).not.toHaveBeenCalled();
 });
});

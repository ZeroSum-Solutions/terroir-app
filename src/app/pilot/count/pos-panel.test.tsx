import { act,createElement,type ReactNode } from "react";
import { createRoot,type Root } from "react-dom/client";
import { beforeEach,afterEach,describe,it,expect,vi } from "vitest";
import { StockWorkspaceLoader } from "../service/stock-workspace";
import { canonicalPosRequest } from "@/domains/pilot/pos/contract";
import { PosPanel } from "./pos-panel";
import { toLocalInput } from "@/lib/pilot/local-datetime";
import { actorUserId,scope,workspace,observe,receipt,event,observation,id } from "@/domains/pilot/pos/fixtures.test-helper";
import { beginPosOperation,clearPosOperation,advancePosOutcome,readPosRecovery,emptyPosDraft,posKey } from "@/domains/pilot/pos/recovery";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
let root:Root;let container:HTMLDivElement;
beforeEach(()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
function button(label:string){const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===label);if(!b)throw new Error(`Missing ${label}`);return b;}
async function click(label:string){await act(async()=>button(label).click());}
async function fill(label:string,value:string){const e=container.querySelector<HTMLInputElement|HTMLSelectElement>(`[aria-label="${label}"]`)!;await act(async()=>{Object.getOwnPropertyDescriptor(e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype,"value")!.set!.call(e,value);e.dispatchEvent(new Event(e instanceof HTMLSelectElement?"change":"input",{bubbles:true}));});}
async function reviewed(fragment:string){const label=[...container.querySelectorAll("label")].find(l=>l.textContent?.includes(fragment))!;await act(async()=>label.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());}
async function mount(){await act(async()=>root.render(<PosPanel actorUserId={actorUserId} scope={scope}/>));await click("Sales records");}
describe("manual POS source workflow",()=>{
 it("refreshes a stale retry from its late confirmation and refuses to clear another instance's newer attempt",async()=>{const pending={actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:"Original source",status:"uncertain" as const}};beginPosOperation(pending,null);const fetchMock=vi.fn().mockImplementation(async()=>Response.json(workspace));vi.stubGlobal("fetch",fetchMock);await mount();const confirmed=advancePosOutcome(observe,{status:"confirmed",receipt})!;await click("Check and send the sales record again");expect(container.textContent).toContain("Sales record saved");expect(fetchMock.mock.calls.filter(([,init])=>(init as RequestInit|undefined)?.method==="POST")).toHaveLength(0);clearPosOperation(actorUserId,scope,confirmed.journal!,draft=>draft);const newer={...pending,journal:{...pending.journal,request:{...observe,operationKey:id(96)},label:"New retained source"}};beginPosOperation(newer,null);await click("Enter another sales record");expect(readPosRecovery(actorUserId,scope).journal).toEqual(newer.journal);expect(container.textContent).toContain("New retained source");expect(container.textContent).toContain("Sales record not confirmed yet");});
 it("requires typed reviewed source, persists a real manual command, and displays one deduplicated external row across new operations",async()=>{const bodies:Record<string,unknown>[]=[];let recorded=false;vi.stubGlobal("fetch",vi.fn(async(_u:string,init?:RequestInit)=>{if(init?.method==="POST"){const r=JSON.parse(String(init.body));bodies.push(r);recorded=true;return Response.json({actorUserId,scope,canonicalRequest:JSON.stringify(r),receipt:{...receipt,operationKey:r.operationKey}});}return Response.json({...workspace,observations:recorded?[observation]:[]});}));await mount();await click("Enter a sale by hand");await fill("Wine and bottle size",workspace.packages[0].packageId);for(const[label,value]of [["Till record number","Register-sale-42"],["Till record version","1"],["Where it came from","Reviewed register record"],["When it happened",toLocalInput("2026-10-10T12:00:00Z")],["ml sold","150"]])await fill(label,value);expect(button("Save sales record").disabled).toBe(true);await reviewed("I checked the till record");await fill("Type RECORD to confirm","RECORD");await click("Save sales record");expect(bodies).toHaveLength(1);expect(bodies[0].command).toEqual({...observe.command,occurredAt:"2026-10-10T12:00:00.000Z"});expect(container.textContent).toContain("Sales record saved");expect(container.textContent).toContain("stock not changed");await click("Enter a sale by hand");await reviewed("I checked the till record");await fill("Type RECORD to confirm","RECORD");await click("Save sales record");expect(bodies).toHaveLength(2);expect(bodies[0].operationKey).not.toBe(bodies[1].operationKey);expect(container.querySelectorAll('article[data-classification="unlinked_sale"]')).toHaveLength(1);expect(container.querySelectorAll('article[data-classification="unmatched_pour"]')).toHaveLength(1);});
 it("restores the original frozen source after lost acknowledgement and only retries identical JSON",async()=>{beginPosOperation({actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:"Original source and wine",status:"uncertain"}},null);const bodies:string[]=[];let lose=true;vi.stubGlobal("fetch",vi.fn(async(_u:string,init?:RequestInit)=>{if(init?.method==="POST"){bodies.push(String(init.body));if(lose)throw new Error("lost acknowledgement");return Response.json({actorUserId,scope,canonicalRequest:JSON.stringify(observe),receipt:{...receipt,replayed:true}});}return Response.json({...workspace,packages:[{...workspace.packages[0],label:"Changed live format"}]});}));await mount();expect(container.textContent).toContain("Original source and wine");await click("Check and send the sales record again");expect(container.textContent).toContain("Sales record not confirmed yet");await act(async()=>root.unmount());root=createRoot(container);lose=false;await mount();await click("Check and send the sales record again");expect(bodies).toEqual([JSON.stringify(observe),JSON.stringify(observe)]);expect(container.textContent).toContain("already saved before");});
 it("offers only actual matching ledger events and never lets a void/refund create a link",async()=>{vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({...workspace,observations:[observation,{...observation,id:id(99),sourceEventId:"Refund-99",financialStatus:"refund"}],events:[event,{...event,id:id(98),quantityMl:75},{...event,id:id(97),undone:true}]})));await mount();await click("Match a sale to a pour");await fill("Sale not matched yet",observation.id);const sales=container.querySelector<HTMLSelectElement>('[aria-label="Sale not matched yet"]')!;expect([...sales.options].map(o=>o.value)).not.toContain(id(99));const events=container.querySelector<HTMLSelectElement>('[aria-label="Pour that matches"]')!;expect([...events.options].map(o=>o.value)).toEqual(["",event.id]);expect(container.textContent).toContain("Void or refund: stock doesn’t change");});
 it("names the matched pour the same way in the list and in the saved record when two references end alike",async()=>{
  const twin={...event,id:event.id.replace(/^0/,"a")};expect(twin.id).not.toBe(event.id);
  vi.stubGlobal("fetch",vi.fn(async(_u:string,init?:RequestInit)=>{if(init?.method==="POST")throw new Error("lost");return Response.json({...workspace,events:[event,twin]});}));
  await mount();await click("Match a sale to a pour");await fill("Sale not matched yet",observation.id);await fill("Pour that matches",twin.id);
  const shown=container.querySelector<HTMLSelectElement>('[aria-label="Pour that matches"]')!.selectedOptions[0].textContent!.split("ref ")[1];
  expect(shown.length).toBeGreaterThan(6);await reviewed("I checked this sale and this pour");await fill("Type LINK to confirm","LINK");
  await click("Match sale to pour");
  expect(readPosRecovery(actorUserId,scope).journal?.label).toContain(`pour ref ${shown} ·`);
 });
 it("shows no rows or write controls without capability and never reads until explicitly opened",async()=>{const fetchMock=vi.fn().mockResolvedValue(Response.json({actorUserId,scope,permission:false,packages:[],observations:[],events:[],links:[]}));vi.stubGlobal("fetch",fetchMock);await act(async()=>root.render(<PosPanel actorUserId={actorUserId} scope={scope}/>));expect(fetchMock).not.toHaveBeenCalled();await click("Sales records");expect(container.textContent).toContain("Nothing was read");expect(container.textContent).not.toContain("Enter a sale by hand");});
 it("blocks scope navigation on corrupt storage without erasing a retained attempt",async()=>{localStorage.setItem(posKey(actorUserId,scope),"corrupt");vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json(workspace)));await mount();expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}))).toBe(false);await click("Try saving sales edits again");expect(localStorage.getItem(posKey(actorUserId,scope))).toBe("corrupt");});
});


it("does not settle an old manual POS acknowledgement after a composed visibility check resumes",async()=>{
 const pending={actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:"Original source",status:"uncertain" as const}};beginPosOperation(pending,null);
 let settle!:(response:Response)=>void,resolve!:(response:Response)=>void,checking=false;
 const stock={actorUserId,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};
 vi.stubGlobal("fetch",vi.fn(async(url:string,init?:RequestInit)=>init?.method==="POST"?new Promise<Response>(done=>{settle=done;}):url.startsWith("/api/pilot/stock")?(checking?new Promise<Response>(done=>{resolve=done;}):Response.json(stock)):Response.json(workspace)));
 await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=> <PosPanel actorUserId={actorUserId} scope={scope}/>}</StockWorkspaceLoader>));
 await click("Sales records");await click("Check and send the sales record again");
 const key=posKey(actorUserId,scope),raw=localStorage.getItem(key);checking=true;
 await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 await act(async()=>resolve(Response.json(stock)));const write=vi.spyOn(Storage.prototype,"setItem");
 await act(async()=>settle(Response.json({actorUserId,scope,canonicalRequest:canonicalPosRequest(observe),receipt})));
 expect(write).not.toHaveBeenCalled();expect(localStorage.getItem(key)).toBe(raw);expect(readPosRecovery(actorUserId,scope).journal?.status).toBe("uncertain");
});


it("purges old POS evidence when only reconciliation permission is revoked while stock remains authorized",async()=>{
 let checking=false;
 const stock={actorUserId,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};
 vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/stock")?Response.json(stock):Response.json(checking?{actorUserId,scope,permission:false,packages:[],observations:[],events:[],links:[]}:workspace)));
 await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=> <PosPanel actorUserId={actorUserId} scope={scope}/>}</StockWorkspaceLoader>));
 await click("Sales records");expect(container.textContent).toContain(observation.sourceEventId);checking=true;
 await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 expect(container.textContent).not.toContain(observation.sourceEventId);expect(container.textContent).toContain("You no longer have access to sales records here");expect(container.querySelector("article")).toBeNull();
});

it("keeps POS evidence hidden on a failed feature check even after stock succeeds, then restores its exact node on retry",async()=>{
 let checking=false,fail=true;
 const stock={actorUserId,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};
 vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/stock")?Response.json(stock):checking&&fail?Response.json({error:"unavailable"},{status:503}):Response.json(workspace)));
 await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=> <PosPanel actorUserId={actorUserId} scope={scope}/>}</StockWorkspaceLoader>));
 await click("Sales records");const row=container.querySelector("article")!;checking=true;
 await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 expect(row.closest("[hidden][inert][aria-hidden='true']")).not.toBeNull();fail=false;await click("Retry feature access");
 expect(container.querySelector("article")).toBe(row);expect(row.closest("[hidden]")).toBeNull();
});

it("shows the chosen wine's list price beside a sale, and never sends it", async () => {
  const packageId = workspace.packages[0].packageId, bodies: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { bodies.push(String(init.body)); throw new Error("lost"); }
    return Response.json(url.startsWith("/api/pilot/list/prices") ? { version: 1, accountId: actorUserId, businessId: scope.tenantId, venueId: scope.venueId, currency: "EUR", timeZone: null, canEdit: false, readAt: "2026-10-12T12:00:00Z",
      prices: [{ packageId, serving: "glass", pourMl: 150, newestPriceId: null, next: null, current: { priceId: id(95), amountMinor: "1150", currency: "EUR", taxBasis: "includes_tax", from: "2026-10-01T12:00:00Z" } }] } : workspace);
  }));
  await mount();
  expect(container.textContent).toContain("a sale is saved without its price");
  await click("Enter a sale by hand");
  expect(container.textContent).not.toContain("List price now");
  await fill("Wine and bottle size", packageId);
  expect(container.textContent).toContain("List price now: Glass 150 ml EUR 11.50 tax included");
  for (const [label, value] of [["Till record number", "R-1"], ["When it happened", toLocalInput("2026-10-10T12:00:00Z")], ["ml sold", "150"]]) await fill(label, value);
  await reviewed("I checked the till record"); await fill("Type RECORD to confirm", "RECORD"); await click("Save sales record");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).not.toMatch(/1150|price|EUR/);
});

it("reads no list price for a saved draft whose wine is not on the list any more", async () => {
  const draft = { ...emptyPosDraft(), packageId: id(77) }, asked: string[] = [];
  localStorage.setItem(posKey(actorUserId, scope), JSON.stringify({ actorUserId, scope, draft, journal: null }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { asked.push(url); return Response.json(workspace); }));
  await mount(); await click("Enter a sale by hand");
  expect(container.textContent).not.toContain("list price");
  expect(asked.filter((url) => url.startsWith("/api/pilot/list/prices"))).toEqual([]);
});

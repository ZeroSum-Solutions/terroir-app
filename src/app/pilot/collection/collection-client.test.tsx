import { act,createElement,type ReactNode } from "react";
import { createRoot,type Root } from "react-dom/client";
import { afterEach,beforeEach,describe,it,expect,vi } from "vitest";
import { CollectionClient } from "./collection-client";
import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { collectionStorageKey,beginCollectionOperation,advanceCollectionOutcome } from "@/domains/pilot/collection/recovery";
import { canonicalCollectionRequest,collectionRequestSchema } from "@/domains/pilot/collection/contract";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotionElement(props:Record<string,unknown>){const {children,initial:_initial,layout:_layout,layoutId:_id,layoutDependency:_dependency,animate:_animate,transition:_transition,whileTap:_tap,...dom}=props;return createElement(tag,dom,children as ReactNode);};return {motion:{button:element("button"),section:element("section"),span:element("span")}};});
const id=(n:number)=>`00000000-0000-0000-0000-${n.toString().padStart(12,"0")}`;
const identity={package_id:id(8),wine_id:id(9),producer_name:"Private Grower",wine_name:"Private Cuvée",vintage_kind:"year" as const,vintage_year:2021,volume_ml:750};
const data:CollectionWorkspace={actorUserId:id(1),scope:{actorId:id(2),tenantId:id(3)},tenantName:"Private Cellar",locations:[{id:id(6),name:"Cool room",parentId:null,kind:"personal_cellar"}],bottles:[{id:id(5),lotId:id(7),locationId:id(6),stateVersion:0,status:"sealed",remainingMl:750,identity}],identities:[identity],photos:[{id:id(10),bottleId:id(5),semantics:"exact_bottle",capturedAt:"2026-10-10T12:00:00Z",recordedAt:"2026-10-10T12:00:00Z"},{id:id(11),bottleId:id(5),semantics:"representative",capturedAt:"2026-10-11T12:00:00Z",recordedAt:"2026-10-11T12:00:00Z"}]};
const roots:Root[]=[];
beforeEach(()=>{(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;localStorage.clear();vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});});
afterEach(async()=>{for(const root of roots.splice(0))await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();localStorage.clear();vi.unstubAllGlobals();});
async function mount(){const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);await act(async()=>root.render(<CollectionClient selector={`?tenantId=${id(3)}`}/>));return {root,container};}
function button(container:ParentNode,text:string){const found=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===text);if(!found)throw new Error(`Missing ${text}`);return found;}
describe("private collection presentation",()=>{
 it("shows no picture and no stand-in when this owner has no photograph",async()=>{vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({...data,photos:[]})));const {container}=await mount();expect(container.textContent).toContain("1 recorded bottle · 1 confirmed place");expect(container.querySelector("figure")).toBeNull();const identifier=container.querySelector<HTMLDetailsElement>("article details")!;expect(identifier.querySelector("p")?.textContent).toBe(id(5));expect(identifier.querySelector("summary")?.textContent).toBe("Full bottle ID");await act(async()=>identifier.querySelector("summary")!.click());expect(identifier.open).toBe(true);expect(container.querySelector("img")).toBeNull();expect(container.querySelector("figure > div")).toBeNull();expect(container.textContent).toContain("Cool room");});

 it("prefers the exact bottle association and replaces a failed private image with an honest state",async()=>{vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json(data)));const {container}=await mount();const image=container.querySelector("img")!;expect(image.alt).toContain("Photograph of this bottle");expect(container.querySelector("figcaption")?.className).toContain("photoCaption");expect(image.src).toContain(`photoId=${id(10)}`);expect(container.textContent).toContain("Cool room");expect(container.textContent).toContain("Showing 1 of 1 bottle");await act(async()=>image.dispatchEvent(new Event("error")));expect(container.textContent).toContain("Photograph unavailable");expect(container.querySelector("figcaption")?.textContent).not.toContain("Exact bottle photograph");expect(container.querySelector("figcaption")?.textContent).not.toContain("captured");expect(container.querySelector("figcaption")?.textContent).toBe("Photograph unavailable");expect(container.querySelector("img")).toBeNull();});
 it("purges private data on session change while retaining only a generic recovery notice",async()=>{vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(Response.json(data)).mockResolvedValue(Response.json({message:"signed out"},{status:401})));const {container}=await mount();const request=collectionRequestSchema.parse({version:1,actorUserId:data.actorUserId,scope:data.scope,operationKey:id(20),command:{version:1,kind:"location",name:"Secret place",parentLocationId:null,locationKind:"personal_cellar"}});beginCollectionOperation(localStorage,request,null);advanceCollectionOutcome(localStorage,request,{status:"uncertain"});await act(async()=>window.dispatchEvent(new Event("terroir:session-changed")));expect(container.textContent).not.toContain("Private Cuvée");expect(container.textContent).not.toContain("Private Grower");expect(container.textContent).not.toContain("Secret place");expect(container.querySelector("img")).toBeNull();expect(container.textContent).toContain("unconfirmed change from your previous session");expect(localStorage.getItem(collectionStorageKey(data.actorUserId,data.scope.tenantId,data.scope.actorId))).not.toBeNull();});
 it("clears only the confirmed add fields so another click cannot silently add a second batch",async()=>{const key=`${collectionStorageKey(data.actorUserId,data.scope.tenantId,data.scope.actorId)}:form`;localStorage.setItem(key,JSON.stringify({producer:"Unsubmitted grower",wine:"Other draft",vintage:"",volume:"750",source:"My label",consent:true,locationName:"Another place",parent:"",locationKind:"personal_cellar",packageId:id(8),count:"2",addLocation:id(6),lastConfirmedKey:""}));const sent:string[]=[];vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(data);sent.push(String(init.body));const r=collectionRequestSchema.parse(JSON.parse(String(init.body)));return Response.json({actorUserId:r.actorUserId,scope:r.scope,operationKey:r.operationKey,canonicalRequest:canonicalCollectionRequest(r),receipt:{version:1,kind:"collection",action:"add",operationKey:r.operationKey,tenantId:r.scope.tenantId,venueId:null,actorId:r.scope.actorId,eventId:id(25),replayed:false,receiptId:id(26),lotId:id(27),bottleIds:[id(28),id(29)],locationId:id(6)}});}));const {container}=await mount();await act(async()=>button(container,"Grow your collection").click());await act(async()=>button(container,"Add these bottles").click());expect(sent).toHaveLength(1);const draft=JSON.parse(localStorage.getItem(key)!);expect(draft.packageId).toBe("");expect(draft.addLocation).toBe("");expect(draft.producer).toBe("Unsubmitted grower");await act(async()=>button(container,"Add these bottles").click());expect(sent).toHaveLength(1);});
});

describe("private collection transitions", () => {
 it("leads to the bottles that left, also when none is in the collection any more", async () => {
  for (const bottles of [data.bottles, []]) {
   vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...data, bottles, photos: [] }))); const { container } = await mount();
   expect([...container.querySelectorAll("a")].filter(link => link.textContent === "Bottles that left").map(link => link.getAttribute("href"))).toEqual([`/pilot/bottles?tenantId=${id(3)}`]);
  }
 });
 it("gives a file of every history, for the person whose collection it is, also when no bottle is in it any more", async () => {
  for (const actorUserId of [data.actorUserId, id(99)]) {
   const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
   vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:histories", revokeObjectURL: () => {} }));
   const rows = [{ bottleId: id(5), wine: { producerName: "Private Grower", wineName: "Private Cuvée", vintageKind: "year", vintageYear: 2021 }, capacityMl: 750, gone: true, entry: { kind: "close", entryId: id(30), at: "2026-10-10T12:00:00.000000Z", version: 3 } }];
   const transport = vi.fn(async (url: string) => Response.json(url.startsWith("/api/pilot/bottles") ? { version: 1, accountId: actorUserId, view: "records", body: { rows, next: null } } : { ...data, bottles: [], photos: [] })); vi.stubGlobal("fetch", transport);
   const { container } = await mount();
   await act(async () => button(container, "Download all histories (CSV)").click()); await act(async () => { await new Promise(done => setTimeout(done)); });
   expect(transport.mock.calls.map(([url]) => url)).toContain("/api/pilot/bottles?view=records");
   expect(saved).toHaveBeenCalledTimes(actorUserId === data.actorUserId ? 1 : 0); saved.mockRestore();
  }
 });
 describe("while that file is being read", () => {
  const ALL = "Download all histories (CSV)", turn = () => act(async () => { await new Promise(done => setTimeout(done)); });
  async function start() {
   const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {}), scrolled = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
   vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:histories", revokeObjectURL: () => {} })); vi.stubGlobal("scrollY", 900);
   const waiting: ((answer: Response) => void)[] = []; let checking = false;
   vi.stubGlobal("fetch", vi.fn((url: string) => checking || url.startsWith("/api/pilot/bottles") ? new Promise<Response>(done => { waiting.unshift(done); }) : Promise.resolve(Response.json(data))));
   const { container } = await mount();
   await act(async () => { button(container, ALL).focus(); button(container, ALL).click(); });
   const rows = [{ bottleId: id(5), wine: { producerName: "Private Grower", wineName: "Private Cuvée", vintageKind: "year", vintageYear: 2021 }, capacityMl: 750, gone: true, entry: { kind: "close", entryId: id(30), at: "2026-10-10T12:00:00.000000Z", version: 3 } }];
   checking = true; const [file] = waiting;
   return { container, saved, scrolled, file: async () => { file(Response.json({ version: 1, accountId: data.actorUserId, view: "records", body: { rows, next: null } })); await turn(); }, check: async (answer: Response) => { waiting[0](answer); await turn(); } };
  }
  it.each(["before", "after"])("a check of who is here that ends %s the file stops nothing, and puts the page back where it was", async when => {
   const { container, saved, scrolled, file, check } = await start(), pressed = button(container, ALL);
   await act(async () => collectionVisible()); vi.stubGlobal("scrollY", 0); expect(pressed.closest("[hidden][inert]")).not.toBeNull();
   // Another return to the tab meanwhile finds the page hidden, and keeps the place from before.
   await act(async () => collectionVisible()); if (when === "after") await file(); expect(scrolled).not.toHaveBeenCalled();
   await check(Response.json(data)); if (when === "before") await file();
   expect(button(container, ALL)).toBe(pressed); expect(pressed.closest("[hidden]")).toBeNull(); expect(saved).toHaveBeenCalledOnce(); expect(scrolled.mock.calls).toEqual([[0, 900]]);
   expect(container.textContent).toContain("The download has started: 1 line about 1 bottle."); expect(document.activeElement).toBe(pressed);
  });
  it("saves nothing once the session changed, and the next page starts at its top", async () => {
   const { container, saved, scrolled, file, check } = await start();
   await act(async () => window.dispatchEvent(new Event("terroir:session-changed"))); await file(); await check(Response.json(data));
   expect(saved).not.toHaveBeenCalled(); expect(container.textContent).not.toContain("The download has started"); expect(button(container, ALL).disabled).toBe(false); expect(scrolled).not.toHaveBeenCalled();
  });
  it.each(["account", "collection"])("keeps no place for another %s that a check finds", async kind => {
   const { container, scrolled, check } = await start(); await act(async () => collectionVisible());
   await check(Response.json(kind === "account" ? { ...data, actorUserId: id(90) } : { ...data, scope: { ...data.scope, tenantId: id(91) } }));
   expect(container.querySelector("article")?.closest("[hidden]")).toBeNull(); expect(scrolled).not.toHaveBeenCalled();
  });
  it.each([401, 403])("keeps no place for whoever is here after a check said %i", async status => {
   const { container, scrolled, check } = await start();
   await act(async () => collectionVisible()); await check(Response.json({ error: "no" }, { status })); expect(container.querySelector("article")).toBeNull();
   await act(async () => status === 403 ? button(container, "Try again").click() : void window.dispatchEvent(new Event("terroir:session-changed"))); await check(Response.json(data)); expect(container.querySelector("article")).not.toBeNull(); expect(scrolled).not.toHaveBeenCalled();
  });
 });
 it("persists selection of a contract-valid fixture bottle without trapping navigation", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(data))); const { container } = await mount();
  await act(async () => button(container, "Move or add a photo").click());
  const key = `${collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId)}:bottle-form`;
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ selected: id(5), expectedVersion: 0 });
  const leave = new Event("terroir:workspace-navigation", { cancelable: true }); await act(async () => window.dispatchEvent(leave));
  expect(leave.defaultPrevented).toBe(false); expect(container.textContent).not.toContain("Try saving again");
 });
 it("allows closing the action panel when only initial bottle details are unreadable", async () => {
  const key = `${collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId)}:bottle-form`; localStorage.setItem(key, "{ corrupt");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(data))); const { container } = await mount();
  await act(async () => button(container, "Grow your collection").click());
  expect(button(container, "Grow your collection").getAttribute("aria-expanded")).toBe("true");
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close action panel"]')!.click());
  expect(button(container, "Grow your collection").getAttribute("aria-expanded")).toBe("false");
  expect(localStorage.getItem(key)).toBe("{ corrupt");
 });

 it("allows navigation after unreadable initial forms, then explicitly preserves each exact raw form before reset", async () => {
  const base = collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId);
  localStorage.setItem(`${base}:form`, "{ malformed collection form");
  localStorage.setItem(`${base}:bottle-form`, "{ malformed bottle details");
  const transport = vi.fn(async (url: string) => Response.json(url.includes("view=recovery-access") ? { actorUserId: data.actorUserId, scope: data.scope } : data)); vi.stubGlobal("fetch", transport);
  const { container } = await mount();
  const leave = new Event("terroir:workspace-navigation", { cancelable: true }); await act(async () => window.dispatchEvent(leave));
  expect(leave.defaultPrevented).toBe(false); expect(button(container, "Move or add a photo").disabled).toBe(true);
  await act(async () => button(container, "Grow your collection").click());
  expect(button(container, "Keep a copy and start fresh").disabled).toBe(false);
  await act(async () => button(container, "Keep a copy and start fresh").click());
  await act(async () => button(container, "Keep a copy and start fresh").click());
  const copies = Array.from({ length: localStorage.length }, (_, n) => localStorage.key(n)!).filter(key => key.includes(":preserved:v1:"));
  expect(copies.map(key => localStorage.getItem(key)).sort()).toEqual(["{ malformed bottle details", "{ malformed collection form"]);
  expect(JSON.parse(localStorage.getItem(`${base}:bottle-form`)!)).toMatchObject({ selected: null, photoRights: false });
  expect(JSON.parse(localStorage.getItem(`${base}:form`)!)).toMatchObject({ producer: "", consent: false });
  expect(button(container, "Move or add a photo").disabled).toBe(false);
  expect(transport).toHaveBeenCalledTimes(3);
  expect(transport.mock.calls.some(call => (call as unknown[])[1] && ((call as unknown[])[1] as RequestInit).method === "POST")).toBe(false);
 });
 it("treats present empty strings as unreadable drafts and preserves them before explicit reset", async () => {
  const base=collectionStorageKey(data.actorUserId,data.scope.tenantId,data.scope.actorId);
  for(const kind of ["form","bottle-form"])localStorage.setItem(`${base}:${kind}`,"");
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.includes("view=recovery-access")?{actorUserId:data.actorUserId,scope:data.scope}:data)));const {container}=await mount();
  expect(button(container,"Move or add a photo").disabled).toBe(true);await act(async()=>button(container,"Grow your collection").click());
  expect(localStorage.getItem(`${base}:form`)).toBe("");expect(localStorage.getItem(`${base}:bottle-form`)).toBe("");
  await act(async()=>button(container,"Keep a copy and start fresh").click());
  await act(async()=>button(container,"Keep a copy and start fresh").click());
  const copies=Array.from({length:localStorage.length},(_,n)=>localStorage.key(n)!).filter(key=>key.includes(":preserved:v1:"));
  expect(copies.map(key=>localStorage.getItem(key))).toEqual(["",""]);
 });
 it("can leave inaccessible initial storage and recheck it without replacing retained bytes", async () => {
  const actual = window.localStorage; let inaccessible = true;
  vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: (key: string) => { if (inaccessible) throw new Error("blocked"); return actual.getItem(key); },
    setItem: (key: string, value: string) => actual.setItem(key, value), removeItem: (key: string) => actual.removeItem(key), get length() { return actual.length; }, clear: () => actual.clear(), key: (index: number) => actual.key(index) });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(data))); const { container } = await mount();
  const leave = new Event("terroir:workspace-navigation", { cancelable: true }); await act(async () => window.dispatchEvent(leave));
  expect(leave.defaultPrevented).toBe(false); expect(button(container, "Keep a copy and start fresh").disabled).toBe(true);
  inaccessible = false;
  await act(async () => button(container, "Check again").click());
  await act(async () => button(container, "Grow your collection").click());
  await act(async () => button(container, "Check again").click());
  await act(async () => button(container, "Check again").click());
  expect(button(container, "Move or add a photo").disabled).toBe(false); expect(actual.length).toBe(0);
 });
 it("keeps navigation guarded when an in-memory edit cannot be persisted", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(data))); const { container } = await mount();
  await act(async () => button(container, "Grow your collection").click());
  const actual = window.localStorage;
  vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: (key: string) => actual.getItem(key), setItem: () => { throw new Error("write blocked"); }, removeItem: (key: string) => actual.removeItem(key), get length() { return actual.length; }, clear: () => actual.clear(), key: (index: number) => actual.key(index) });
  const input = [...container.querySelectorAll<HTMLInputElement>("input")].find(input => input.closest("label")?.textContent === "Producer")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Unsaved grower"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  const leave = new Event("terroir:workspace-navigation", { cancelable: true }); await act(async () => window.dispatchEvent(leave));
  expect(leave.defaultPrevented).toBe(true); expect(input.value).toBe("Unsaved grower");
  expect(button(container, "Try saving again")).not.toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close action panel"]')!.click());
  expect(button(container, "Grow your collection").getAttribute("aria-expanded")).toBe("true");
  expect(input.value).toBe("Unsaved grower");
 });

 it("hides the previous tenant immediately while a replacement read is pending and denied", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(data)).mockReturnValueOnce(new Promise<Response>(done => { resolve = done; })));
  const { root, container } = await mount();
  expect(container.textContent).toContain("Private Cuvée");
  await act(async () => root.render(<CollectionClient selector={`?tenantId=${id(4)}`} />));
  expect(container.textContent).not.toContain("Private Cuvée");
  expect(container.querySelector("img")).toBeNull();
  await act(async () => resolve(Response.json({ message: "denied" }, { status: 403 })));
  expect(container.querySelector("h1")?.textContent).toBe("You can’t open this collection");
  expect(container.querySelector('a[href="/login"]')).toBeNull();
 });

 it("cannot restore an old account response arriving in the session-change batch", async () => {
  let old!: (response: Response) => void;
  let current!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn()
   .mockReturnValueOnce(new Promise<Response>(done => { old = done; }))
   .mockReturnValueOnce(new Promise<Response>(done => { current = done; })));
  const { container } = await mount();
  await act(async () => {
   window.dispatchEvent(new Event("terroir:session-changed"));
   old(Response.json(data));
   await Promise.resolve();
  });
  expect(container.textContent).not.toContain("Private Cuvée");
  await act(async () => current(Response.json({ message: "signed out" }, { status: 401 })));
  expect(container.querySelector("h1")?.textContent).toBe("Sign in to open your collection");
  expect(container.querySelector('a[href="/login"]')?.textContent).toBe("Sign in");
 });

 it("retains the exact photo retry when its reselected file cannot be read", async () => {
  const request = collectionRequestSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope,
   operationKey: id(20), command: { version: 1, kind: "photo", bottleId: id(5),
    objectPath: `${data.scope.tenantId}/${id(5)}/${id(20)}.png`, sha256: "a".repeat(64), mimeType: "image/png", byteSize: 8,
    capturedAt: "2026-10-10T12:00:00Z", semantics: "exact_bottle", rights: "owner-created" } });
  beginCollectionOperation(localStorage,request,null);advanceCollectionOutcome(localStorage,request,{status:"uncertain"});
  const fetchMock = vi.fn().mockResolvedValue(Response.json(data)); vi.stubGlobal("fetch", fetchMock);
  const { container } = await mount();
  expect(button(container,"Move or add a photo").disabled).toBe(true);
  const identifier=container.querySelector<HTMLDetailsElement>("article details")!;
  await act(async()=>identifier.querySelector("summary")!.click());
  expect(identifier.open).toBe(true);expect(identifier.querySelector("p")?.textContent).toBe(id(5));
  // A place is a way into the list, so its bottles are not listed twice.
  expect(container.querySelectorAll('[aria-labelledby="cellar-heading"] details')).toHaveLength(0);
  const file = new File([new Uint8Array(8)], "original.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: vi.fn().mockRejectedValue(new Error("unreadable")) });
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await act(async () => button(container, "Check and send again").click());
  expect(container.textContent).toContain("can’t be read");
  expect(fetchMock.mock.calls.some(call => call[1]?.method === "POST")).toBe(false);
  expect(localStorage.getItem(collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId))).toContain(request.operationKey);
 });
});


function collectionField(container: ParentNode, label: string) {
 const field=[...container.querySelectorAll<HTMLInputElement|HTMLSelectElement>("input,select")].find(input=>input.closest("label")?.textContent?.trim()===label || input.closest("label")?.textContent?.trim().startsWith(label));
 if(!field)throw new Error(`Missing collection field ${label}`);return field;
}
async function collectionFill(field: HTMLInputElement|HTMLSelectElement, value: string) {
 await act(async()=>{Object.getOwnPropertyDescriptor(field instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype,"value")!.set!.call(field,value);field.dispatchEvent(new Event(field instanceof HTMLSelectElement?"change":"input",{bubbles:true}));});
}
async function collectionUntil(condition:()=>boolean) { for(let n=0;n<100;n++){if(condition())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,2));});}throw new Error("Collection state did not settle");}
const collectionVisible=()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}}));
function failCollectionWrites() {
 const backing=window.localStorage;let failing=true;
 const writes=vi.fn((key:string,value:string)=>{if(failing)throw new Error("quota");backing.setItem(key,value);});
 vi.spyOn(window,"localStorage","get").mockReturnValue({get length(){return backing.length;},clear:backing.clear.bind(backing),key:backing.key.bind(backing),getItem:backing.getItem.bind(backing),setItem:writes,removeItem:backing.removeItem.bind(backing)});
 return {backing,writes,restore:()=>{failing=false;}};
}
describe("private collection visibility revalidation",()=>{
 it.each(["Producer","Place name"])("preserves the quota-failed latest %s and exact nodes hidden through a failed check and same-owner retry",async label=>{
  let resolve!:(response:Response)=>void,checking=false;
  vi.stubGlobal("fetch",vi.fn(async()=>checking?new Promise<Response>(done=>{resolve=done;}):Response.json(data)));
  const {container}=await mount();await act(async()=>button(container,"Grow your collection").click());
  const input=collectionField(container,label),storage=failCollectionWrites();
  await collectionFill(input,"Latest unsaved private value");expect(container.textContent).toContain("can’t save your changes");storage.writes.mockClear();checking=true;
  await act(async()=>collectionVisible());expect(input.closest("[hidden][inert][aria-hidden='true']")).not.toBeNull();
  await act(async()=>button(container,"Try saving again").click());expect(storage.writes).not.toHaveBeenCalled();
  await act(async()=>resolve(Response.json({error:"unavailable"},{status:503})));expect(input.closest("[hidden][inert]")).not.toBeNull();expect(input.value).toBe("Latest unsaved private value");
  await act(async()=>button(container,"Try again").click());await act(async()=>resolve(Response.json({...data,scope:{...data.scope}})));
  expect(collectionField(container,label)).toBe(input);expect(input.value).toBe("Latest unsaved private value");expect(input.closest("[hidden]")).toBeNull();
  expect(container.textContent).toContain("can’t save your changes");expect(storage.writes).not.toHaveBeenCalled();
 });
 it("retains quota-failed bottle details and the selected original File through same-owner visibility",async()=>{
  let resolve!:(response:Response)=>void,checking=false;
  const posts:FormData[]=[];
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST"){posts.push(init.body as FormData);return Response.json({error:"stop"},{status:503});}return checking?new Promise<Response>(done=>{resolve=done;}):Response.json(data);}));
  const {container}=await mount();await act(async()=>button(container,"Move or add a photo").click());expect(button(container,"Bottle details · Private Cuvée").getAttribute("aria-expanded")).toBe("true");
  const time=collectionField(container,"When the photo was taken");await collectionFill(time,"2026-10-10T12:00");
  await act(async()=>collectionField(container,"I created this still image").click());
  const file=new File([new Uint8Array([1,2,3])],"owner-original.png",{type:"image/png"});const read=vi.fn(async()=>new Uint8Array([1,2,3]).buffer);Object.defineProperty(file,"arrayBuffer",{value:read});
  const input=collectionField(container,"Your image") as HTMLInputElement;Object.defineProperty(input,"files",{configurable:true,value:[file]});await act(async()=>input.dispatchEvent(new Event("change",{bubbles:true})));
  const storage=failCollectionWrites();await collectionFill(time,"2026-10-11T13:30");expect(container.textContent).toContain("can’t save your changes");storage.writes.mockClear();checking=true;
  await act(async()=>collectionVisible());expect(time.closest("[hidden][inert]")).not.toBeNull();await act(async()=>resolve(Response.json(data)));
  expect(collectionField(container,"When the photo was taken")).toBe(time);expect(time.value).toBe("2026-10-11T13:30");expect(collectionField(container,"Your image")).toBe(input);expect(input.files?.[0]).toBe(file);
  expect(container.textContent).toContain("can’t save your changes");expect(storage.writes).not.toHaveBeenCalled();
  storage.restore();await act(async()=>button(container,"Try saving again").click());expect(button(container,"Save photo").disabled).toBe(false);
  await act(async()=>button(container,"Save photo").click());await collectionUntil(()=>posts.length===1&&container.textContent?.includes("The photo couldn’t be checked")===true);expect(read).toHaveBeenCalledOnce();expect(posts).toHaveLength(1);expect(posts[0].get("photo")).toBe(file);
 });
 it.each(["denied","signed-out","actor","scope"])("purges retained private nodes after %s revalidation",async kind=>{
  let resolve!:(response:Response)=>void;
  vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(Response.json(data)).mockImplementationOnce(()=>new Promise<Response>(done=>{resolve=done;})));
  const {container}=await mount();const node=container.querySelector("article");await act(async()=>collectionVisible());
  await act(async()=>resolve(kind==="denied"||kind==="signed-out"?Response.json({error:"denied"},{status:kind==="denied"?403:401}):Response.json(kind==="actor"?{...data,actorUserId:id(90)}:{...data,scope:{...data.scope,actorId:id(91)}})));
  expect(container.querySelector("article")).not.toBe(node);if(kind==="denied"||kind==="signed-out")expect(container.querySelector("article")).toBeNull();
 });
 it.each(["file","digest","validation"] as const)("blocks an obsolete %s photo preparation after same-owner visibility resumes",async phase=>{
  let resolve!:(response:Response)=>void,release!:(value:ArrayBuffer)=>void,validate!:(response:Response)=>void,checking=false;
  const posts:FormData[]=[];
  const transport=vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST"){posts.push(init.body as FormData);return new Promise<Response>(done=>{validate=done;});}return checking?new Promise<Response>(done=>{resolve=done;}):Response.json(data);});vi.stubGlobal("fetch",transport);
  const {container}=await mount();await act(async()=>button(container,"Move or add a photo").click());expect(button(container,"Bottle details · Private Cuvée").getAttribute("aria-expanded")).toBe("true");
  await collectionFill(collectionField(container,"When the photo was taken"),"2026-10-10T12:00");await act(async()=>collectionField(container,"I created this still image").click());
  const file=new File([new Uint8Array([1,2,3])],"pending.png",{type:"image/png"});Object.defineProperty(file,"arrayBuffer",{value:()=>phase==="file"?new Promise<ArrayBuffer>(done=>{release=done;}):Promise.resolve(new Uint8Array([1,2,3]).buffer)});
  if(phase==="digest")vi.spyOn(crypto.subtle,"digest").mockImplementationOnce(()=>new Promise<ArrayBuffer>(done=>{release=done;}));
  const input=collectionField(container,"Your image");Object.defineProperty(input,"files",{configurable:true,value:[file]});await act(async()=>input.dispatchEvent(new Event("change",{bubbles:true})));await act(async()=>button(container,"Save photo").click());await collectionUntil(()=>phase==="validation"?typeof validate==="function":typeof release==="function");checking=true;
  await act(async()=>collectionVisible());await act(async()=>resolve(Response.json(data)));const storage=failCollectionWrites();
  await act(async()=>{if(phase==="validation"){const request=collectionRequestSchema.parse(JSON.parse(String(posts[0].get("operation"))));validate(Response.json({validated:true,canonicalRequest:canonicalCollectionRequest(request)}));}else release(new Uint8Array(32).buffer);});
  expect(posts).toHaveLength(phase==="validation"?1:0);expect(storage.writes).not.toHaveBeenCalled();expect(storage.backing.getItem(collectionStorageKey(data.actorUserId,data.scope.tenantId,data.scope.actorId))).toBeNull();expect(button(container,"Save photo").disabled).toBe(false);
 });
});


it("does not start a private inventory export from the retained hidden collection",async()=>{
 let resolve!:(response:Response)=>void,checking=false;
 const transport=vi.fn(async(_url:string)=>checking?new Promise<Response>(done=>{resolve=done;}):Response.json(data));vi.stubGlobal("fetch",transport);
 const {container}=await mount();const exportButton=button(container,"Download all bottles (CSV)");checking=true;
 await act(async()=>collectionVisible());expect(exportButton.closest("[hidden][inert]")).not.toBeNull();await act(async()=>exportButton.click());
 expect(transport.mock.calls.some(([url])=>url.includes("/export"))).toBe(false);
 await act(async()=>resolve(Response.json(data)));expect(button(container,"Download all bottles (CSV)")).toBe(exportButton);expect(exportButton.closest("[hidden]")).toBeNull();
});


function collectionLocationAck(request:ReturnType<typeof collectionRequestSchema.parse>) {
 return {actorUserId:request.actorUserId,scope:request.scope,operationKey:request.operationKey,canonicalRequest:canonicalCollectionRequest(request),receipt:{version:1,kind:"collection",action:"location",operationKey:request.operationKey,tenantId:request.scope.tenantId,venueId:null,actorId:request.scope.actorId,eventId:id(80),locationId:id(81),replayed:false}};
}
async function pendingCollectionLocation() {
 let settle!:(response:Response)=>void,request!:ReturnType<typeof collectionRequestSchema.parse>;
 vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(data);request=collectionRequestSchema.parse(JSON.parse(String(init.body)));return new Promise<Response>(done=>{settle=done;});}));
 const view=await mount();await act(async()=>button(view.container,"Grow your collection").click());await collectionFill(collectionField(view.container,"Place name"),"Ordinary teardown cellar");await act(async()=>button(view.container,"Add this place").click());
 expect(typeof settle).toBe("function");await act(async()=>view.root.unmount());roots.splice(roots.indexOf(view.root),1);
 return {settle,request};
}
it("keeps the person's place while a saved change is read again, also once there was a return to the tab",async()=>{
 const scrolled=vi.spyOn(window,"scrollTo").mockImplementation(()=>{});let read:((response:Response)=>void)|undefined,waits=false;
 vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?Response.json(collectionLocationAck(collectionRequestSchema.parse(JSON.parse(String(init.body))))):waits?new Promise<Response>(done=>{read=done;}):Response.json(data)));
 const {container}=await mount();await act(async()=>collectionVisible());
 await act(async()=>button(container,"Grow your collection").click());await collectionFill(collectionField(container,"Place name"),"North wall");
 waits=true;vi.stubGlobal("scrollY",700);await act(async()=>button(container,"Add this place").click());await collectionUntil(()=>read!==undefined);
 expect(container.querySelector("article")!.closest("[hidden][inert]")).not.toBeNull();vi.stubGlobal("scrollY",0);
 await act(async()=>read!(Response.json(data)));expect(container.querySelector("article")!.closest("[hidden]")).toBeNull();expect(scrolled.mock.calls).toEqual([[0,700]]);
});
it("settles an exact dispatched collection ACK after an ordinary provider route unmount",async()=>{
 const {settle,request}=await pendingCollectionLocation();expect(JSON.parse(localStorage.getItem(collectionStorageKey(data.actorUserId,data.scope.tenantId,data.scope.actorId))!).status).toBe("prepared");
 await act(async()=>settle(Response.json(collectionLocationAck(request))));
 expect(JSON.parse(localStorage.getItem(collectionStorageKey(data.actorUserId,data.scope.tenantId,data.scope.actorId))!).status).toBe("confirmed");
});
it.each(["visibility","auth"] as const)("does not settle an ACK when %s changes after the provider route unmounted",async reason=>{
 const {settle,request}=await pendingCollectionLocation();const key=collectionStorageKey(data.actorUserId,data.scope.tenantId,data.scope.actorId),raw=localStorage.getItem(key);
 await act(async()=>{if(reason==="visibility")collectionVisible();else window.dispatchEvent(new Event("terroir:session-changed"));});
 await act(async()=>settle(Response.json(collectionLocationAck(request))));expect(localStorage.getItem(key)).toBe(raw);
});

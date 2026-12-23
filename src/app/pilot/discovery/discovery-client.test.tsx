import { act,createElement,type ReactNode } from "react";
import { createRoot,type Root } from "react-dom/client";
import { beforeEach,afterEach,describe,it,expect,vi } from "vitest";
import { scope,candidate,assertion,receipt,id } from "@/domains/pilot/advice/fixtures.test-helper";
import { saveAdviceDraft,emptyAssertion,adviceStorageKey } from "@/domains/pilot/advice/recovery";
const push=vi.hoisted(()=>vi.fn());vi.mock("next/navigation",()=>({useRouter:()=>({push})}));
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const {children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
import { DiscoveryClient } from "./discovery-client";
import { reveal } from "./reveal.test-helper";
const workspace={scope,title:"Authorized venue",observedAt:"2026-10-11T12:00:00Z",canAssertFacts:true,providerStatus:"configured",candidates:[candidate]};
let root:Root;let container:HTMLDivElement;
beforeEach(()=>{localStorage.clear();push.mockReset();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
function button(label:string){const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent===label);if(!b)throw new Error(`Missing ${label}`);return b;}
async function click(label:string){await reveal(button(label));await act(async()=>button(label).click());}
async function type(element:HTMLTextAreaElement,value:string){await reveal(element);await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(element,value);element.dispatchEvent(new Event("input",{bubbles:true}));});}
async function search(value:string){await act(async()=>{const element=container.querySelector<HTMLInputElement>('input[aria-label="Search wines in stock"]')!;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(element,value);element.dispatchEvent(new Event("input",{bubbles:true}));});}
async function include(wineName:string){const card=[...container.querySelectorAll("article")].find(c=>c.querySelector("h3")?.textContent===wineName)!;const box=await reveal(card.querySelector<HTMLInputElement>('input[type="checkbox"]')!);await act(async()=>box.click());}
function consent(){return container.querySelector<HTMLInputElement>('input[aria-label="Consent to share this request with Typesafe JEV"]')!;}
async function agree(){const box=await reveal(consent());await act(async()=>box.click());}
function fallback(request: {requestId:string;context:{packageId:string}[]}){return Response.json({scope,requestId:request.requestId,canonicalRequest:JSON.stringify(request),checkedAt:new Date().toISOString(),status:"manual_review",reason:"missing_evidence",packageId:null,confidence:null,candidatePackageIds:[],excluded:request.context.map(c=>({packageId:c.packageId,reason:"missing_evidence"})),notes:[],supportingAssertionIds:[],seller:"unavailable"});}
describe("actual discovery consent/recovery/handoff UI",()=>{
 it("marks missing evidence as risk, keeps unknown words in body type, and separates available stock actions",async()=>{
  const transport=vi.fn().mockResolvedValue(Response.json({...workspace,candidates:[{...candidate,evidence:[],vintageKind:"unknown",vintageYear:null,sealedPackages:1}]}));vi.stubGlobal("fetch",transport);
  await act(async()=>root.render(<DiscoveryClient/>));
  const card=container.querySelector("article")!;await click("Ask for advice");
  const warning=[...card.querySelectorAll("p")].find(p=>p.textContent?.startsWith("Wine facts:"))!;
  expect(warning.className).toContain("bg-risk-wash");expect(warning.className).toContain("text-risk-ink");expect(warning.textContent).toContain("Advice can't rank this wine for this request");
  const vintage=[...card.querySelectorAll("p")].find(p=>p.textContent?.startsWith("Vintage unknown"))!;
  expect(vintage.className).not.toContain("mono");expect(vintage.querySelector("span")?.textContent).toBe("750");
  expect(card.textContent).toContain("sealed bottle");expect(card.textContent).not.toContain("sealed bottles");
  expect(container.textContent).toContain("In stock · 1 wine");
  expect(button("Check stock again").parentElement).toBe(button("Record facts for this wine").parentElement);
  expect(button("Check stock again").parentElement?.className).toContain("gap-sm");
  expect(transport.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
 });
 it("does not evaluate before explicit shortlist/per-request consent and resets consent after provider fallback",async()=>{const writes:unknown[]=[];vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST"){const r=JSON.parse(String(init.body));writes.push(r);return Response.json({scope,requestId:r.requestId,canonicalRequest:JSON.stringify(r),checkedAt:new Date().toISOString(),status:"unavailable",reason:"missing_token",packageId:null,confidence:null,candidatePackageIds:[candidate.packageId],excluded:[],notes:[],supportingAssertionIds:[],seller:"unavailable"});}return Response.json(workspace);}));await act(async()=>root.render(<DiscoveryClient/>));await type(container.querySelector("textarea")!,"Dinner preferences");expect(button("Get advice").disabled).toBe(true);expect(consent().disabled).toBe(true);await include(candidate.wineName);await agree();await click("Get advice");expect(writes).toHaveLength(1);expect(writes[0]).toMatchObject({consent:true,context:[{packageId:candidate.packageId,assertionIds:[candidate.evidence[0].assertionId]}]});expect(button("Get advice").disabled).toBe(true);expect(container.textContent).toContain("advice service isn't signed in");expect(container.textContent).toContain("No wine was ranked");expect(container.textContent).toContain("Buying isn't available here");});
 it("restores original labels and exact uncertain assertion on reload, ignoring a newly shown wine label",async()=>{expect(saveAdviceDraft({scope,query:"",task:"pairing",assertion:emptyAssertion(),journal:{request:assertion,label:"Original retained wine",status:"uncertain"}})).toBe(true);const bodies:string[]=[];let fail=true;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST"){bodies.push(String(init.body));if(fail)throw new Error("lost response");return Response.json({scope,canonicalRequest:JSON.stringify(assertion),receipt});}return Response.json({...workspace,candidates:[{...candidate,wineName:"Changed visible label"}]});}));await act(async()=>root.render(<DiscoveryClient/>));expect(container.textContent).toContain("Original retained wine");await click("Send the same facts again");expect(container.textContent).toContain("Not sure the wine facts were saved");await act(async()=>root.unmount());root=createRoot(container);fail=false;await act(async()=>root.render(<DiscoveryClient/>));await click("Send the same facts again");expect(bodies).toEqual([JSON.stringify(assertion),JSON.stringify(assertion)]);expect(container.textContent).toContain("Wine facts saved");});
 it("rechecks again on final navigation and stays when stock disappears",async()=>{let checks=0;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST"){checks++;return Response.json({scope,packageId:candidate.packageId,checkedAt:new Date().toISOString(),available:checks===1,sealedPackages:checks===1?2:0,openBottles:0,destination:checks===1?`/pilot/service?businessId=${scope.tenantId}&venueId=${scope.venueId}`:null,seller:"unavailable"});}return Response.json(workspace);}));await act(async()=>root.render(<DiscoveryClient/>));await click("Check stock again");await click("Continue to service");expect(checks).toBe(2);expect(push).not.toHaveBeenCalled();expect(container.textContent).toContain("no longer available");});
 describe("a wine that turns out to be gone",()=>{
  const other={...candidate,packageId:id(60),wineName:"Other wine",evidence:[]};
  const notice=()=>[...container.querySelectorAll<HTMLElement>('[role="alert"]')].find(e=>e.textContent?.includes("no longer available"));
  /** Answers each stock check in turn: true is still in stock. */
  function serve(...answers:boolean[]){vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json({...workspace,candidates:[candidate,other]});const available=answers.shift()!;return Response.json({scope,packageId:JSON.parse(String(init.body)).packageId,checkedAt:new Date().toISOString(),available,sealedPackages:available?2:0,openBottles:0,destination:available?`/pilot/service?businessId=${scope.tenantId}&venueId=${scope.venueId}`:null,seller:"unavailable"});}));}
  const inCard=async(wineName:string,label:string)=>{const card=[...container.querySelectorAll("article")].find(c=>c.querySelector("h3")?.textContent===wineName)!;const b=[...card.querySelectorAll("button")].find(b=>b.textContent===label)!;await reveal(b);await act(async()=>b.click());};
  const cards=()=>[...container.querySelectorAll("article h3")].map(h=>h.textContent);
  it.each([["a stock check",[false],["Check stock again"]],["the check before leaving",[true,false],["Check stock again","Continue to service"]]] as const)("leaves the list after %s, and the notice names it and takes focus",async(_name,answers,presses)=>{
   serve(...answers);await act(async()=>root.render(<DiscoveryClient/>));expect(cards()).toHaveLength(2);
   for(const press of presses)await inCard(candidate.wineName,press);
   expect(cards()).toEqual(["Other wine"]);expect(container.textContent).toContain("In stock · 1 wine");
   expect(notice()?.textContent).toContain(candidate.wineName);expect(notice()?.textContent).not.toContain("Refresh stock");expect(document.activeElement).toBe(notice());expect(push).not.toHaveBeenCalled();
  });
  it("asks for a new choice when the gone wine was chosen for advice, and takes consent back",async()=>{
   serve(false);await act(async()=>root.render(<DiscoveryClient/>));await include(candidate.wineName);await agree();expect(consent().checked).toBe(true);
   await inCard(candidate.wineName,"Check stock again");
   expect(consent().checked).toBe(false);expect(consent().disabled).toBe(true);expect(container.textContent).toContain("A chosen wine is no longer in stock here.");
  });
  it("keeps other choices and consent when a wine that was not chosen is gone",async()=>{
   serve(false);await act(async()=>root.render(<DiscoveryClient/>));await include("Other wine");await agree();
   await inCard(candidate.wineName,"Check stock again");
   expect(cards()).toEqual(["Other wine"]);expect(consent().checked).toBe(true);
  });
 });
 it("suppresses prior stock synchronously during a deferred foreign-scope read and ignores late old-session work",async()=>{let release:(r:Response)=>void=()=>{};vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(Response.json(workspace)).mockImplementationOnce(()=>new Promise<Response>(r=>{release=r;})));await act(async()=>root.render(<DiscoveryClient selectionQuery={`?businessId=${scope.tenantId}&venueId=${scope.venueId}`}/>));expect(container.textContent).toContain(candidate.wineName);await act(async()=>root.render(<DiscoveryClient selectionQuery={`?tenantId=${id(99)}`}/>));expect(container.textContent).not.toContain(candidate.wineName);expect(container.textContent).toContain("Loading wines in stock");await act(async()=>window.dispatchEvent(new Event("terroir:session-changed")));await act(async()=>release(Response.json({...workspace,scope:{...scope,tenantId:id(99),venueId:null},candidates:[{...candidate,wineName:"Private cellar wine"}]})));expect(container.textContent).not.toContain("Private cellar wine");expect(container.textContent).not.toContain(candidate.wineName);});
 it("keeps honest stock-only mode when the provider is unconfigured and hides unauthorized assertion controls",async()=>{const fetchMock=vi.fn().mockResolvedValue(Response.json({...workspace,providerStatus:"not_configured",canAssertFacts:false}));vi.stubGlobal("fetch",fetchMock);await act(async()=>root.render(<DiscoveryClient/>));expect(container.textContent).toContain("Wines are listed A to Z until you search.");expect(container.textContent).toContain(candidate.wineName);expect(container.textContent).not.toContain("Get advice");expect(consent()).toBeNull();expect(container.querySelector("textarea")).toBeNull();expect(container.querySelector('article input[type="checkbox"]')).toBeNull();expect(container.textContent).not.toContain("Wine facts:");expect(container.querySelector('input[aria-label="Search wines in stock"]')).not.toBeNull();expect(container.querySelector('select[aria-label="Filter by wine facts"]')).toBeNull();expect(container.textContent).not.toContain("Record wine facts");expect(fetchMock).toHaveBeenCalledTimes(1);});
 it("keeps the facts filter for someone who can record facts, without promising advice",async()=>{vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({...workspace,providerStatus:"not_configured",canAssertFacts:true})));await act(async()=>root.render(<DiscoveryClient/>));const words=[...container.querySelectorAll('select[aria-label="Filter by wine facts"] option')].map(o=>o.textContent);expect(words).toContain("Facts complete");expect(words.join()).not.toContain("advice");});
 it("allows exit but blocks new sends when initial storage is corrupt, preserving bytes",async()=>{const key=adviceStorageKey(scope);localStorage.setItem(key,"corrupt retained attempt");const fetchMock=vi.fn().mockResolvedValue(Response.json(workspace));vi.stubGlobal("fetch",fetchMock);await act(async()=>root.render(<DiscoveryClient/>));const navigation=new CustomEvent("terroir:workspace-navigation",{cancelable:true,detail:{destination:"/pilot/service"}});expect(window.dispatchEvent(navigation)).toBe(true);expect(button("Get advice").disabled).toBe(true);await click("Check saved work again");expect(localStorage.getItem(key)).toBe("corrupt retained attempt");expect(fetchMock).toHaveBeenCalledTimes(2);});
 it("finds the ninth format and sends only its exact previewed assertions",async()=>{
  const stock=Array.from({length:9},(_,i)=>({...candidate,packageId:id(20+i),wineName:`Wine ${i+1}`,evidence:candidate.evidence.map(e=>({...e,packageId:id(20+i),assertionId:id(40+i)}))}));const writes:unknown[]=[];
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST"){const r=JSON.parse(String(init.body));writes.push(r);return fallback(r);}return Response.json({...workspace,candidates:stock});}));
  await act(async()=>root.render(<DiscoveryClient/>));await search("Wine 9");expect(container.querySelectorAll("article")).toHaveLength(1);await include("Wine 9");
  expect([...container.querySelectorAll<HTMLElement>("[data-advice-package-id]")].map(e=>e.dataset.advicePackageId)).toEqual([id(28)]);
  expect([...container.querySelectorAll<HTMLElement>("[data-advice-assertion-id]")].map(e=>e.dataset.adviceAssertionId)).toEqual([id(48)]);
  await type(container.querySelector("textarea")!,"A family meal");await agree();await click("Get advice");
  expect(writes).toHaveLength(1);expect(writes[0]).toMatchObject({context:[{packageId:id(28),assertionIds:[id(48)]}]});expect(container.textContent).toContain("More wine facts needed");
 });
 it("says there is no clear suggestion, not that facts are missing, when the advice is uncertain",async()=>{
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json({...workspace,candidates:[{...candidate,wineName:"Wine 1"}]});const answer=await fallback(JSON.parse(String(init.body))).json();return Response.json({...answer,reason:"low_confidence"});}));
  await act(async()=>root.render(<DiscoveryClient/>));await include("Wine 1");await type(container.querySelector("textarea")!,"Dinner");await agree();await click("Get advice");
  expect(container.textContent).toContain("No clear suggestion");expect(container.textContent).not.toContain("More wine facts needed");
 });
 it("caps at eight, preserves filtered selections and invalidates consent/results for changes",async()=>{
  const stock=Array.from({length:9},(_,i)=>({...candidate,packageId:id(20+i),wineName:`Wine ${i+1}`}));vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?fallback(JSON.parse(String(init.body))):Response.json({...workspace,candidates:stock})));
  await act(async()=>root.render(<DiscoveryClient/>));for(let i=1;i<=8;i++)await include(`Wine ${i}`);
  const ninth=[...container.querySelectorAll("article")].find(c=>c.querySelector("h3")?.textContent==="Wine 9")!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;expect(ninth.disabled).toBe(false);expect(ninth.getAttribute("aria-disabled")).toBe("true");await include("Wine 9");expect(container.querySelectorAll("[data-advice-package-id]")).toHaveLength(8);expect(container.textContent).toContain("Remove one before adding another");
  await type(container.querySelector("textarea")!,"Dinner");await agree();expect(consent().checked).toBe(true);
  await search("Wine 9");expect(consent().checked).toBe(false);expect(container.querySelectorAll("[data-advice-package-id]")).toHaveLength(8);
  await search("");await include("Wine 1");await include("Wine 9");await agree();await click("Get advice");expect(container.textContent).toContain("More wine facts needed");
  await include("Wine 2");expect(container.textContent).not.toContain("More wine facts needed");await agree();
  await act(async()=>{const facet=container.querySelector<HTMLSelectElement>('select[aria-label="Filter by wine facts"]')!;facet.value="missing_evidence";facet.dispatchEvent(new Event("change",{bubbles:true}));});expect(consent().checked).toBe(false);expect(container.querySelectorAll("article")).toHaveLength(0);expect(container.querySelectorAll("[data-advice-package-id]")).toHaveLength(7);
 });
 it("reloads an old uncertain draft with an empty shortlist and clears consent on cross-tab/request/evidence refresh",async()=>{
  const old={scope,query:"Dinner",task:"pairing",assertion:emptyAssertion(),journal:{request:assertion,label:"Original retained wine",status:"uncertain"}};localStorage.setItem(adviceStorageKey(scope),JSON.stringify(old));let current=workspace;
  const transport=vi.fn().mockImplementation(async()=>Response.json(current));vi.stubGlobal("fetch",transport);await act(async()=>root.render(<DiscoveryClient/>));expect(container.querySelectorAll("[data-advice-package-id]")).toHaveLength(0);expect(container.textContent).toContain("Original retained wine");
  await include(candidate.wineName);await agree();expect(consent().checked).toBe(true);
  const saved=JSON.parse(localStorage.getItem(adviceStorageKey(scope))!);localStorage.setItem(adviceStorageKey(scope),JSON.stringify({...saved,query:"A new dinner"}));await act(async()=>window.dispatchEvent(new StorageEvent("storage",{key:adviceStorageKey(scope)})));expect(consent().checked).toBe(false);expect(container.querySelector("textarea")?.value).toBe("A new dinner");expect(JSON.parse(localStorage.getItem(adviceStorageKey(scope))!).journal).toEqual(old.journal);
  await agree();await type(container.querySelector("textarea")!,"Changed again");expect(consent().checked).toBe(false);
  await agree();current={...workspace,candidates:[{...candidate,evidence:[]}]};await click("Refresh stock");expect(consent().checked).toBe(false);expect(container.textContent).toContain("No wine facts recorded");expect(transport.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
 });

 it("keeps a failed edit's original comparison basis when another tab changes the stored draft",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json(workspace)));await act(async()=>root.render(<DiscoveryClient/>));
  await type(container.querySelector("textarea")!,"Saved dinner");const key=adviceStorageKey(scope);const original=localStorage.getItem(key)!;
  const writer=vi.spyOn(localStorage,"setItem").mockImplementationOnce(()=>{throw new Error("quota");});
  await type(container.querySelector("textarea")!,"Held dinner");writer.mockRestore();
  const newer=JSON.stringify({...JSON.parse(original),query:"Other tab dinner"});localStorage.setItem(key,newer);
  await act(async()=>window.dispatchEvent(new StorageEvent("storage",{key})));await click("Check saved work again");
  expect(localStorage.getItem(key)).toBe(newer);expect(container.querySelector("textarea")?.value).toBe("Held dinner");
  expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}))).toBe(false);
 });
 it("restores a missing uncertain journal with its exact original operation before allowing requests",async()=>{
  const draft={scope,query:"Dinner",task:"pairing",assertion:emptyAssertion(),journal:{request:assertion,label:"Original retained wine",status:"uncertain"}};
  const key=adviceStorageKey(scope);localStorage.setItem(key,JSON.stringify(draft));const posts:unknown[]=[];
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST"){posts.push(init.body);throw new Error("lost");}return Response.json(workspace);}));
  await act(async()=>root.render(<DiscoveryClient/>));localStorage.removeItem(key);
  await act(async()=>window.dispatchEvent(new StorageEvent("storage",{key})));expect(button("Send the same facts again").disabled).toBe(true);
  await click("Check saved work again");expect(JSON.parse(localStorage.getItem(key)!).journal).toEqual(draft.journal);
  await click("Send the same facts again");expect(posts).toEqual([JSON.stringify(assertion)]);
 });
 it("does not manufacture an uncertain operation when begin retention fails before any POST",async()=>{
  const draft={scope,query:"Dinner",task:"pairing",assertion:{...emptyAssertion(),packageId:candidate.packageId,sourceRef:"My tasting",observedAt:"2026-10-10T12:00:00Z",grapes:"Syrah"},journal:null};
  const key=adviceStorageKey(scope);localStorage.setItem(key,JSON.stringify(draft));const transport=vi.fn(async()=>Response.json(workspace));vi.stubGlobal("fetch",transport);
  await act(async()=>root.render(<DiscoveryClient/>));await click("Record wine facts");
  await act(async()=>{const label=[...container.querySelectorAll("label")].find(l=>l.textContent?.includes("saved permanently"))!;label.querySelector<HTMLInputElement>("input")!.click();const field=container.querySelector<HTMLInputElement>('input[aria-label="Type SAVE to confirm"]')!;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(field,"SAVE");field.dispatchEvent(new Event("input",{bubbles:true}));});
  const writer=vi.spyOn(localStorage,"setItem").mockImplementationOnce(()=>{throw new Error("quota");});await click("Save wine facts");writer.mockRestore();
  expect(container.textContent).toContain("The wine facts were not sent");expect(JSON.parse(localStorage.getItem(key)!).journal).toBeNull();
  await click("Check saved work again");expect(JSON.parse(localStorage.getItem(key)!).journal).toBeNull();expect(container.textContent).not.toContain("Not sure the wine facts were saved");
  expect(transport.mock.calls).toHaveLength(2);
 });

 it("never treats a competing write before a local edit as that edit's original basis",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json(workspace)));await act(async()=>root.render(<DiscoveryClient/>));
  await type(container.querySelector("textarea")!,"Saved dinner");const key=adviceStorageKey(scope);const original=localStorage.getItem(key)!;
  const newer=JSON.stringify({...JSON.parse(original),query:"Other tab dinner"});localStorage.setItem(key,newer);
  // No storage event has reached this tab yet.
  await type(container.querySelector("textarea")!,"Held dinner");await click("Check saved work again");
  expect(localStorage.getItem(key)).toBe(newer);expect(container.querySelector("textarea")?.value).toBe("Held dinner");
  expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}))).toBe(false);
 });
 it("explains a held draft from another scope without disclosing its private labels",async()=>{
  let current=workspace;vi.stubGlobal("fetch",vi.fn(async()=>Response.json(current)));await act(async()=>root.render(<DiscoveryClient/>));
  const writer=vi.spyOn(localStorage,"setItem").mockImplementationOnce(()=>{throw new Error("quota");});await type(container.querySelector("textarea")!,"Private held dinner");writer.mockRestore();
  const before=localStorage.getItem(adviceStorageKey(scope));
  current={...workspace,scope:{...scope,tenantId:id(99),venueId:id(98)},title:"Another authorized workspace"};await act(async()=>root.render(<DiscoveryClient selectionQuery={`?businessId=${id(99)}&venueId=${id(98)}`}/>));
  expect(container.textContent).toContain("This tab has unsaved work from another account or place");expect(container.querySelector("textarea")!.value).toBe("");expect(container.textContent).not.toContain("Private held dinner");
  expect([...container.querySelectorAll("button")].some(b=>b.textContent==="Check saved work again")).toBe(false);expect(localStorage.getItem(adviceStorageKey(scope))).toBe(before);
  expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}))).toBe(false);
 });
 it("adopts a matching late confirmation after a same-scope storage epoch change",async()=>{
  const draft={scope,query:"Dinner",task:"pairing",assertion:emptyAssertion(),journal:{request:assertion,label:"Original retained wine",status:"uncertain"}};
  const key=adviceStorageKey(scope);localStorage.setItem(key,JSON.stringify(draft));let release:(r:Response)=>void=()=>{};
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?new Promise<Response>(r=>{release=r;}):Response.json(workspace)));
  await act(async()=>root.render(<DiscoveryClient/>));await click("Send the same facts again");
  await act(async()=>window.dispatchEvent(new StorageEvent("storage",{key})));
  await act(async()=>release(Response.json({scope,canonicalRequest:JSON.stringify(assertion),receipt})));
  expect(container.textContent).toContain("Wine facts saved");expect(container.textContent).not.toContain("Not sure the wine facts were saved");
  await type(container.querySelector("textarea")!,"New dinner");expect(JSON.parse(localStorage.getItem(key)!).journal.status).toBe("confirmed");
  expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}))).toBe(true);
 });

 it("never shows an old account's late assertion after session replacement",async()=>{
  const draft={scope,query:"Dinner",task:"pairing",assertion:emptyAssertion(),journal:{request:assertion,label:"Private prior-account wine",status:"uncertain"}};
  const key=adviceStorageKey(scope);localStorage.setItem(key,JSON.stringify(draft));let release:(r:Response)=>void=()=>{};let current=workspace;
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?new Promise<Response>(r=>{release=r;}):Response.json(current)));
  await act(async()=>root.render(<DiscoveryClient/>));await click("Send the same facts again");
  current={...workspace,scope:{...scope,actorUserId:id(91),actorId:id(92),tenantId:id(93)},title:"New authorized account"};
  await act(async()=>window.dispatchEvent(new Event("terroir:session-changed")));
  await act(async()=>release(Response.json({scope,canonicalRequest:JSON.stringify(assertion),receipt})));
  expect(container.textContent).toContain("New authorized account");expect(container.textContent).not.toContain("Private prior-account wine");expect(container.textContent).not.toContain("Wine facts saved");
  expect(JSON.parse(localStorage.getItem(key)!).journal.status).toBe("confirmed");
  await type(container.querySelector("textarea")!,"New account dinner");expect(JSON.parse(localStorage.getItem(adviceStorageKey(current.scope))!).journal).toBeNull();
 });

 it("preserves failed in-tab edits when a matching late confirmation settles storage",async()=>{
  const draft={scope,query:"Dinner",task:"pairing",assertion:emptyAssertion(),journal:{request:assertion,label:"Original retained wine",status:"uncertain"}};
  const key=adviceStorageKey(scope);localStorage.setItem(key,JSON.stringify(draft));let release:(r:Response)=>void=()=>{};
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?new Promise<Response>(r=>{release=r;}):Response.json(workspace)));
  await act(async()=>root.render(<DiscoveryClient/>));await click("Send the same facts again");
  await act(async()=>window.dispatchEvent(new StorageEvent("storage",{key})));
  const writer=vi.spyOn(localStorage,"setItem").mockImplementationOnce(()=>{throw new Error("quota");});await type(container.querySelector("textarea")!,"Held new dinner");writer.mockRestore();
  await act(async()=>release(Response.json({scope,canonicalRequest:JSON.stringify(assertion),receipt})));
  expect(container.querySelector("textarea")?.value).toBe("Held new dinner");expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}))).toBe(false);
  expect(JSON.parse(localStorage.getItem(key)!).query).toBe("Dinner");expect(JSON.parse(localStorage.getItem(key)!).journal.status).toBe("confirmed");
  await click("Check saved work again");expect(JSON.parse(localStorage.getItem(key)!).query).toBe("Held new dinner");expect(JSON.parse(localStorage.getItem(key)!).journal.status).toBe("confirmed");
  expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}))).toBe(true);
 });

 it("refreshes the comparison basis after explicitly clearing a rejected assertion",async()=>{
  const draft={scope,query:"Dinner",task:"pairing",assertion:emptyAssertion(),journal:{request:assertion,label:"Rejected wine",status:"rejected"}};
  const key=adviceStorageKey(scope);localStorage.setItem(key,JSON.stringify(draft));vi.stubGlobal("fetch",vi.fn(async()=>Response.json(workspace)));
  await act(async()=>root.render(<DiscoveryClient/>));await click("Clear and start again");expect(JSON.parse(localStorage.getItem(key)!).journal).toBeNull();
  const writer=vi.spyOn(localStorage,"setItem").mockImplementationOnce(()=>{throw new Error("quota");});await type(container.querySelector("textarea")!,"Held after clear");writer.mockRestore();
  await click("Check saved work again");expect(JSON.parse(localStorage.getItem(key)!).query).toBe("Held after clear");expect(JSON.parse(localStorage.getItem(key)!).journal).toBeNull();
  expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}))).toBe(true);
 });

});

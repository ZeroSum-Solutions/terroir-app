import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {VenuePlacesPanel} from "./venue-places-panel";
import {user,scope,id,workspace,bottle} from "@/domains/custody/venue-place.fixtures.test-helper";
import {locatedBottleSchema} from "@/domains/custody/stock-read";
import {readVenuePlaceRecovery} from "@/domains/custody/venue-place-recovery";
import {captureWorkflowAdmission,type AdmissionFrame} from "@/domains/custody/workflow-admission";
import {createServiceCommand} from "@/domains/custody/physical-command";
import type {PhysicalRequest} from "@/domains/custody/physical-request";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
const selected=locatedBottleSchema.parse({bottle,custodyLocationId:id(12),locationLabel:"Bin",identity:{wineId:bottle.wineId,packageId:id(23),producerName:"Producer",wineName:"Wine",vintageKind:"non_vintage",vintageYear:null,volumeMl:750}});
let root:Root,container:HTMLDivElement;const committed=vi.fn();
beforeEach(()=>{localStorage.clear();committed.mockReset();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:true,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
async function until(condition:()=>boolean){const deadline=Date.now()+10_000;while(Date.now()<deadline){if(condition())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});}throw new Error("did not settle");}
const find=(text:string)=>[...container.querySelectorAll<HTMLButtonElement>("button")].find(node=>node.textContent?.trim()===text);
async function click(text:string){const b=find(text);if(!b)throw new Error(`Missing ${text}`);await act(async()=>b.click());}
async function fill(label:string,value:string){const node=container.querySelector<HTMLInputElement|HTMLSelectElement>(`[aria-label="${label}"]`)!,prototype=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;await act(async()=>{Object.getOwnPropertyDescriptor(prototype,"value")!.set!.call(node,value);node.dispatchEvent(new Event(node instanceof HTMLSelectElement?"change":"input",{bubbles:true}));});}
/** The pour a person would make next: only the places record can stop it. */
function pourIsAdmitted(){const open={...bottle,status:"open" as const,remainingMl:500},command=createServiceCommand(open,scope,{operationKey:id(80),kind:"pour",amountMl:100}),request:PhysicalRequest={version:1,actorUserId:user,scope,operationKey:id(80),action:"service",command};
 try{captureWorkflowAdmission(localStorage,{workflow:"service",actorUserId:user,scope,generation:1,editorRevision:1,form:null,failedSave:false,request,formsRaw:null} as AdmissionFrame);return true;}catch{return false;}}
const asManager=workspace,asReceiver={...workspace,permissions:{managePlaces:false,placeSealed:true}},asNobody={...workspace,permissions:{managePlaces:false,placeSealed:false}};
let seen:unknown=asManager;const dirty=vi.fn();
const recheck=()=>act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
/** A new bin is sent and the answer never comes, so the change is kept as unanswered. */
async function sendWithoutAnswer(){
 seen=asManager;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?Response.json({code:"venue_places_denied"},{status:403}):Response.json(seen)));
 await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed} onDirty={dirty}/>));
 await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place name"]'));
 await fill("Parent place",id(11));await fill("Place kind","bin");await fill("Parent place",id(11));await fill("Place name","New bin");await act(async()=>container.querySelector<HTMLInputElement>('[aria-label="I checked this place change"]')!.click());
 await click("Add place");await until(()=>readVenuePlaceRecovery(user,scope).journal?.status==="uncertain");
}
const lastDirty=()=>dirty.mock.calls.at(-1)?.[0];
beforeEach(()=>dirty.mockReset());
describe("an unanswered place change that can't be sent",()=>{
 it("can be set aside inside the open panel when only the permission for its kind is gone",async()=>{
  await sendWithoutAnswer();seen=asReceiver;await recheck();
  await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");await click("Yes, set it aside");
  await until(()=>readVenuePlaceRecovery(user,scope).journal===null);expect(pourIsAdmitted()).toBe(true);expect(committed).toHaveBeenCalledTimes(1);
 });
 it("is not offered for a kind of change the person can still send",async()=>{
  await sendWithoutAnswer();await recheck();await until(()=>!!find("Check and send the place change again"));
  expect(find("Set this place change aside")).toBeUndefined();
 });
 it("keeps the page held until it is set aside, and then lets go",async()=>{
  await sendWithoutAnswer();seen=asNobody;await recheck();await until(()=>container.textContent?.includes("You no longer have access")===true);
  expect(lastDirty()).toBe(true);expect(find("Set this place change aside")).toBeDefined();
  await click("Set this place change aside");await click("Yes, set it aside");expect(lastDirty()).toBe(false);
 });
 it("is not wiped when another tab settled it and saved new work before the click",async()=>{
  await sendWithoutAnswer();seen=asNobody;await recheck();await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");
  const other={...readVenuePlaceRecovery(user,scope),journal:null,draft:{...readVenuePlaceRecovery(user,scope).draft,name:"Other tab work"}};
  localStorage.setItem(Object.keys(localStorage).find(k=>k.startsWith("terroir:venue-places"))!,JSON.stringify(other));
  await click("Yes, set it aside");
  expect(readVenuePlaceRecovery(user,scope).draft.name).toBe("Other tab work");expect(committed).not.toHaveBeenCalled();expect(container.textContent).toContain("couldn’t set it aside");
 });
 it("can be set aside when what is kept is an unsent draft, with no change on its way",async()=>{
  seen=asManager;vi.stubGlobal("fetch",vi.fn(async()=>Response.json(seen)));
  await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed} onDirty={dirty}/>));
  await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place name"]'));await fill("Place name","Back room");
  seen=asNobody;await recheck();await until(()=>container.textContent?.includes("You no longer have access")===true);
  expect(lastDirty()).toBe(true);expect(pourIsAdmitted()).toBe(false);
  await click("Set this place change aside");await click("Yes, set it aside");
  expect(readVenuePlaceRecovery(user,scope).draft.name).toBe("");expect(pourIsAdmitted()).toBe(true);expect(lastDirty()).toBe(false);
 });
 it("can be set aside when the kept record can't be read",async()=>{
  seen=asNobody;vi.stubGlobal("fetch",vi.fn(async()=>Response.json(seen)));
  localStorage.setItem(`terroir:venue-places:v1:${user}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`,"corrupt");
  seen=asManager;await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed} onDirty={dirty}/>));
  await click("Places and moving bottles");seen=asNobody;await recheck();await until(()=>container.textContent?.includes("You no longer have access")===true);
  await click("Set this place change aside");await click("Yes, set it aside");
  expect(readVenuePlaceRecovery(user,scope).journal).toBeNull();expect(pourIsAdmitted()).toBe(true);
 });
 it("puts the focus on the result after it is set aside, and back on the first button after Keep it",async()=>{
  await sendWithoutAnswer();seen=asNobody;await recheck();await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");await click("Keep it");expect(document.activeElement).toBe(find("Set this place change aside"));
  await click("Set this place change aside");await click("Yes, set it aside");
  expect(document.activeElement?.textContent).toContain("set aside");expect(container.contains(document.activeElement)).toBe(true);
 });
});

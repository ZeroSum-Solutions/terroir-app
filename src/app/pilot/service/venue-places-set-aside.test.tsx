import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {VenuePlacesPanel} from "./venue-places-panel";
import {StockWorkspaceLoader} from "./stock-workspace";
import {user,scope,id,workspace,bottle,receipt} from "@/domains/custody/venue-place.fixtures.test-helper";
import {locatedBottleSchema} from "@/domains/custody/stock-read";
import {readVenuePlaceRecovery,setAsideVenuePlace,venuePlaceRecoveryKey} from "@/domains/custody/venue-place-recovery";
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
const key=venuePlaceRecoveryKey(user,scope),copies=()=>Object.keys(localStorage).filter(k=>k.startsWith(`${key}:set-aside:`));
const stubReads=()=>vi.stubGlobal("fetch",vi.fn(async()=>Response.json(seen)));
async function show(){await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed} onDirty={dirty}/>));await click("Places and moving bottles");await until(()=>!container.textContent?.includes("Loading places"));}
/** A new bin is sent and the answer never comes, so the change is kept as unanswered. */
async function sendWithoutAnswer(){
 seen=asManager;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?Response.json({code:"venue_places_denied"},{status:403}):Response.json(seen)));
 await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed} onDirty={dirty}/>));
 await sendNewBin();
}
async function sendNewBin(){
 await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place name"]'));
 await fill("Parent place",id(11));await fill("Place kind","bin");await fill("Parent place",id(11));await fill("Place name","New bin");await act(async()=>container.querySelector<HTMLInputElement>('[aria-label="I checked this place change"]')!.click());
 await click("Add place");await until(()=>readVenuePlaceRecovery(user,scope).journal?.status==="uncertain");
}
const lastDirty=()=>dirty.mock.calls.at(-1)?.[0];
beforeEach(()=>dirty.mockReset());
describe("an unanswered place change that can't be sent",()=>{
 it("can be set aside inside the open panel when only the permission for its kind is gone",async()=>{
  await sendWithoutAnswer();const sent=localStorage.getItem(key);seen=asReceiver;await recheck();
  await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");await click("Yes, set it aside");
  await until(()=>readVenuePlaceRecovery(user,scope).journal===null);expect(copies().map(k=>localStorage.getItem(k))).toEqual([sent]);expect(pourIsAdmitted()).toBe(true);expect(committed).toHaveBeenCalledTimes(1);
 });
 it("is not offered for a kind of change the person can still send",async()=>{
  await sendWithoutAnswer();await recheck();await until(()=>!!find("Check and send the place change again"));
  expect(find("Set this place change aside")).toBeUndefined();
 });
 it("keeps pours held until it is set aside, and then lets go",async()=>{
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
  expect(readVenuePlaceRecovery(user,scope).draft.name).toBe("Other tab work");expect(committed).not.toHaveBeenCalled();expect(container.textContent).toContain("Nothing was set aside");
  // The next press stands for what is kept now, which this page has read again.
  await click("Set this place change aside");await click("Yes, set it aside");expect(readVenuePlaceRecovery(user,scope).draft.name).toBe("");expect(lastDirty()).toBe(false);expect(copies().map(k=>localStorage.getItem(k))).toEqual([JSON.stringify(other)]);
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
 it.each([["in the open panel",asReceiver],["once access is gone",asNobody]] as const)("never erases another tab's work that this page didn't show, %s",async(_where,after)=>{
  await sendWithoutAnswer();const kept=readVenuePlaceRecovery(user,scope),other=JSON.stringify({...kept,journal:null,draft:{...kept.draft,name:"Other tab work"}});
  seen=after;let release=()=>{};const gate=new Promise<void>(done=>{release=done;});vi.stubGlobal("fetch",vi.fn(async()=>{await gate;return Response.json(seen);}));
  await recheck();localStorage.setItem(key,other);await act(async()=>release());await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");await click("Yes, set it aside");
  if(after===asReceiver){expect(localStorage.getItem(key)).toBe(other);expect(committed).not.toHaveBeenCalled();await until(()=>container.querySelector<HTMLInputElement>('[aria-label="Place name"]')?.value==="Other tab work");expect(container.textContent).toContain("Nothing was set aside");}
  else{expect(copies().map(k=>localStorage.getItem(k))).toEqual([other]);expect(pourIsAdmitted()).toBe(true);}
 });
 it("keeps a copy of a change that was there before the panel was opened, when access ends before it is shown",async()=>{
  await sendWithoutAnswer();const raw=localStorage.getItem(key)!;await act(async()=>root.unmount());root=createRoot(container);
  vi.stubGlobal("fetch",vi.fn(()=>new Promise<Response>(()=>{})));
  await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed} onDirty={dirty}/>));await click("Places and moving bottles");
  seen=asNobody;stubReads();await recheck();await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");await click("Yes, set it aside");expect(copies().map(k=>localStorage.getItem(k))).toEqual([raw]);expect(pourIsAdmitted()).toBe(true);
 });
 it("keeps the way out and holds pours while storage can't be read",async()=>{
  await sendWithoutAnswer();const raw=localStorage.getItem(key);seen=asNobody;await recheck();await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");const closed=vi.spyOn(localStorage,"getItem").mockImplementation(()=>{throw new Error("closed");});
  try{await click("Yes, set it aside");expect(container.textContent).toContain("couldn’t set it aside");expect(lastDirty()).toBe(true);expect(find("Set this place change aside")).toBeDefined();}finally{closed.mockRestore();}
  await click("Set this place change aside");await click("Yes, set it aside");expect(lastDirty()).toBe(false);expect(copies().map(k=>localStorage.getItem(k))).toEqual([raw]);
 });
 it("asks for another try, not for a change to be set aside, when another tab saves while this one reads",async()=>{
  await sendWithoutAnswer();const raw=localStorage.getItem(key)!;await act(async()=>root.unmount());root=createRoot(container);stubReads();
  const digest=crypto.subtle.digest.bind(crypto.subtle);vi.spyOn(crypto.subtle,"digest").mockImplementation(async(...args)=>{const out=await digest(...args);localStorage.setItem(key,localStorage.getItem(key)+" ");return out;});
  await show();await until(()=>container.textContent?.includes("Places couldn’t load")===true);
  expect(container.textContent).not.toContain("can’t be read");expect(find("Set this place change aside")).toBeUndefined();expect(localStorage.getItem(key)!.trim()).toBe(raw);
 });
 it.each(["confirmed","rejected"] as const)("can be set aside once access is gone when it was %s and its details are still kept",async status=>{
  await sendWithoutAnswer();const kept=readVenuePlaceRecovery(user,scope),c=kept.journal!.request;
  await act(async()=>root.unmount());root=createRoot(container);
  localStorage.setItem(key,JSON.stringify({...kept,journal:{...kept.journal,status,...(status==="confirmed"?{receipt:receipt(c)}:{})}}));
  await show();seen=asNobody;await recheck();await until(()=>!!find("Set this place change aside"));expect(pourIsAdmitted()).toBe(false);
  await click("Set this place change aside");await click("Yes, set it aside");
  expect(pourIsAdmitted()).toBe(true);expect(lastDirty()).toBe(false);
 });
 it.each([["is not a record",false],["was altered",true]] as const)("offers the way out after a reload when what is kept %s, and keeps a copy",async(_what,altered)=>{
  await sendWithoutAnswer();await act(async()=>root.unmount());root=createRoot(container);
  const raw=altered?localStorage.getItem(key)!.replaceAll("New bin","Old bin"):"corrupt";localStorage.setItem(key,raw);
  seen=asReceiver;await show();await until(()=>!!find("Set this place change aside"));expect(localStorage.getItem(key)).toBe(raw);
  await click("Set this place change aside");await click("Yes, set it aside");
  await until(()=>container.querySelector<HTMLInputElement>('[aria-label="Place name"]')?.value==="");
  expect(pourIsAdmitted()).toBe(true);expect(copies().map(k=>localStorage.getItem(k))).toEqual([raw]);expect(lastDirty()).toBe(false);expect(container.textContent).toContain("was set aside");
 });
 it("changes nothing when the copy can't be kept, says so, and forgets that after Keep it is pressed on a new try",async()=>{
  localStorage.setItem(key,"corrupt");seen=asReceiver;stubReads();await show();await until(()=>!!find("Set this place change aside"));
  const full=vi.spyOn(localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});
  try{for(let press=0;press<2;press++){await click("Set this place change aside");await click("Yes, set it aside");expect(container.textContent).toContain("couldn’t set it aside");expect(document.activeElement?.textContent).toContain("couldn’t set it aside");}}finally{full.mockRestore();}
  expect(localStorage.getItem(key)).toBe("corrupt");expect(copies()).toEqual([]);
  await click("Set this place change aside");expect(container.textContent).not.toContain("couldn’t set it aside");await click("Keep it");expect(container.textContent).not.toContain("couldn’t set it aside");
 });
 it("can be set aside after a reload by someone who has since lost the permission for its kind",async()=>{
  await sendWithoutAnswer();await act(async()=>root.unmount());root=createRoot(container);seen=asReceiver;await show();await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");await click("Yes, set it aside");expect(pourIsAdmitted()).toBe(true);await until(()=>lastDirty()===false);
 });
 it("offers no resend to someone who can't send it",async()=>{
  await sendWithoutAnswer();seen=asReceiver;await recheck();await until(()=>!!find("Set this place change aside"));
  expect(find("Check and send the place change again")).toBeUndefined();
 });
 it.each([["in the open panel",asReceiver],["once access is gone",asNobody]] as const)("can't be set aside while it is still being sent, %s",async(_where,after)=>{
  await sendWithoutAnswer();let answer!:(value:Response)=>void;
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?new Promise<Response>(done=>{answer=done;}):Response.json(seen)));
  await click("Check and send the place change again");await until(()=>!!answer);
  seen=after;await recheck();await until(()=>!!find("Set this place change aside"));
  expect(find("Set this place change aside")!.disabled).toBe(true);expect(container.textContent).toContain("still being sent");
  await act(async()=>answer(Response.json({code:"venue_places_denied"},{status:403})));await until(()=>!find("Set this place change aside")!.disabled);
 });
 it("isn't sent twice at once, so one answer can't open the way out while another send is waiting",async()=>{
  await sendWithoutAnswer();const answers:((value:Response)=>void)[]=[];
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?new Promise<Response>(done=>{answers.push(done);}):Response.json(seen)));
  await click("Check and send the place change again");await until(()=>answers.length===1);
  await recheck();await until(()=>!!find("Check and send the place change again")&&!find("Check and send the place change again")!.closest("[hidden]"));
  expect(find("Check and send the place change again")!.disabled).toBe(true);expect(container.textContent).toContain("still being sent");
  await click("Check and send the place change again");expect(answers).toHaveLength(1);
  await act(async()=>answers[0](Response.json({},{status:503})));await until(()=>!find("Check and send the place change again")!.disabled);
 });
 it("lets the person leave when what is kept can't be read, but still holds pours",async()=>{
  localStorage.setItem(key,"corrupt");seen=asManager;stubReads();await show();await until(()=>!!find("Set this place change aside"));
  const leave=new Event("terroir:workspace-navigation",{cancelable:true});window.dispatchEvent(leave);expect(leave.defaultPrevented).toBe(false);expect(lastDirty()).toBe(true);
 });
 it("leaves the panel usable when the places can't be read again afterwards",async()=>{
  await sendWithoutAnswer();seen=asReceiver;await recheck();await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");vi.stubGlobal("fetch",vi.fn(async()=>Response.json({},{status:503})));await click("Yes, set it aside");
  await until(()=>container.textContent?.includes("Places couldn’t load")===true);expect(container.textContent).toContain("was set aside");expect(container.textContent).not.toContain("Pours can");expect(lastDirty()).toBe(true);const again=find("Refresh places")??find("Load places again");expect(again?.disabled).toBe(false);
  stubReads();await click(again!.textContent!.trim());await until(()=>!container.textContent?.includes("Places couldn’t load"));expect(lastDirty()).toBe(false);
 });
 it.each([["in the open panel",asReceiver],["once access is gone",asNobody]] as const)("says what came of it and moves the focus there, once the stock check that follows shows the screen again, %s",async(_where,after)=>{
  const stock={actorUserId:user,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};let gate:Promise<void>|null=null,release=()=>{};
  seen=asManager;vi.stubGlobal("fetch",vi.fn(async(url:string,init?:RequestInit)=>{if(url.startsWith("/api/pilot/stock")){await gate;return Response.json(stock);}return init?.method==="POST"?Response.json({code:"venue_places_denied"},{status:403}):Response.json(seen);}));
  await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{(_data,refresh)=><VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={refresh} onDirty={dirty}/>}</StockWorkspaceLoader>));
  await until(()=>!!find("Places and moving bottles"));await sendNewBin();seen=after;await recheck();await until(()=>!!find("Set this place change aside")&&!find("Set this place change aside")!.closest("[hidden]"));
  await click("Set this place change aside");gate=new Promise(done=>{release=done;});
  const hiddenFocus:boolean[]=[];document.addEventListener("focusin",event=>hiddenFocus.push(!!(event.target as Element).closest("[hidden]")));
  await click("Yes, set it aside");await act(async()=>release());
  await until(()=>document.activeElement?.textContent==="The place change was set aside. A copy of it stays in this browser.");
  expect(document.activeElement!.closest("[hidden]")).toBeNull();expect(hiddenFocus).not.toContain(true);
 });
});
describe("storage that can't be read",()=>{
 const leave=()=>{const event=new Event("terroir:workspace-navigation",{cancelable:true});window.dispatchEvent(event);return !event.defaultPrevented;};
 it("never says that it kept a copy when there was no text to copy",()=>{
  expect(setAsideVenuePlace(user,scope,null)).toBe("changed");expect(copies()).toEqual([]);expect(localStorage.getItem(key)).toBeNull();
 });
 it("lets a person leave when nothing they typed would be lost, and still holds pours",async()=>{
  seen=asManager;stubReads();const read=localStorage.getItem.bind(localStorage);
  vi.spyOn(localStorage,"getItem").mockImplementation(name=>{if(name===key)throw new Error("blocked");return read(name);});
  await show();await until(()=>container.textContent?.includes("Places couldn’t load")===true);
  expect(leave()).toBe(true);expect(lastDirty()).toBe(true);
 });
});

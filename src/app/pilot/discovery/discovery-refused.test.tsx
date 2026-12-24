import { act,createElement,type ReactNode } from "react";
import { createRoot,type Root } from "react-dom/client";
import { beforeEach,afterEach,describe,it,expect,vi } from "vitest";
import { scope,candidate,assertion } from "@/domains/pilot/advice/fixtures.test-helper";
import { adviceStorageKey,emptyAssertion } from "@/domains/pilot/advice/recovery";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
vi.mock("next/navigation",()=>({useRouter:()=>({push:vi.fn()})}));
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const {children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
import { DiscoveryClient } from "./discovery-client";
import { reveal } from "./reveal.test-helper";
const workspace={scope,title:"Authorized venue",observedAt:"2026-10-11T12:00:00Z",canAssertFacts:true,providerStatus:"configured",candidates:[candidate]};
let root:Root;let container:HTMLDivElement;let status:number|null;let reads:number;/** Holds the next answer until it is called. */let hold:boolean;let release:()=>void;
const key=adviceStorageKey(scope);const checked=()=>Response.json({scope,packageId:candidate.packageId,checkedAt:new Date().toISOString(),available:true,sealedPackages:7,openBottles:0,destination:`/pilot/service?businessId=${scope.tenantId}&venueId=${scope.venueId}`,seller:"unavailable"});
beforeEach(async()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});
 status=null;reads=0;hold=false;localStorage.setItem(key,JSON.stringify({scope,query:"",task:"pairing",assertion:emptyAssertion(),journal:{request:assertion,label:"Sent wine",status:"uncertain"}}));
 vi.stubGlobal("fetch",vi.fn(async(url:string,init?:RequestInit)=>{if(init?.method!=="POST")reads++;const answer=()=>status===null?url.includes("/recheck")?checked():Response.json(workspace):Response.json({message:"x"},{status});
  if(!hold)return answer();hold=false;return new Promise<Response>(done=>{release=()=>done(answer());});}));
 container=document.createElement("div");document.body.append(container);root=createRoot(container);await act(async()=>root.render(<DiscoveryClient/>));expect(container.textContent).toContain(candidate.wineName);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
async function click(label:string){const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent===label);if(!b)throw new Error(`Missing ${label}`);await reveal(b);await act(async()=>b.click());}
const actions:[string,()=>Promise<void>][]=[
 ["a stock check",()=>click("Check stock again")],
 ["a refresh behind the screen",()=>act(async()=>emitProposalChanged({businessId:scope.tenantId,venueId:scope.venueId!}))],
 ["a request for advice",async()=>{const words=await reveal(container.querySelector("textarea")!);await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(words,"Dinner");words.dispatchEvent(new Event("input",{bubbles:true}));});for(const box of ['article input[type="checkbox"]','input[aria-label="Consent to share this request with Typesafe JEV"]']){const e=await reveal(container.querySelector<HTMLInputElement>(box)!);await act(async()=>e.click());}await click("Get advice");}],
 ["the check before leaving",async()=>{const real=status;status=null;const wait=hold;hold=false;await click("Check stock again");status=real;hold=wait;await click("Continue to service");}],
];
const facts:[string,()=>Promise<void>]=["a send of wine facts",()=>click("Send the same facts again")];
const refusals:[number,string][]=[[401,"Sign in to see the wines in stock."],[403,"This account can't see stock here."]];
describe.each([...actions,facts])("Discover when %s is answered",(name,act_)=>{
 it.each([401,403])("%i after another tab changed the draft, takes everything off the screen too",async code=>{
  // A refresh has nothing to be overtaken by: it is not tied to the draft.
  if(name==="a refresh behind the screen")return;
  status=code;hold=true;await act_();expect(container.textContent).toContain(candidate.wineName);const before=localStorage.getItem(key);
  await act(async()=>window.dispatchEvent(new StorageEvent("storage",{key})));await act(async()=>release());
  for(const gone of [candidate.wineName,"Sent wine",workspace.title])expect(container.textContent).not.toContain(gone);expect(container.querySelector("textarea")).toBeNull();
  expect(localStorage.getItem(key)).toBe(before);
 });
 it.each(name===facts[0]?[refusals[0],[403,"This account can't record wine facts here."] as [number,string]]:refusals)("%i, takes the stock, counts and facts off the screen and says why",async(code,words)=>{
  status=code;await act_();
  expect(container.textContent).toContain(words);expect(container.querySelector("article")).toBeNull();
  for(const gone of [candidate.wineName,candidate.producerName,"sealed bottle","Syrah",workspace.title])expect(container.textContent).not.toContain(gone);
  // The same answer would come back, so coming online again doesn't ask by itself.
  const before=reads;await act(async()=>window.dispatchEvent(new Event("online")));expect(reads).toBe(before);
  await act(async()=>emitProposalChanged({businessId:scope.tenantId,venueId:scope.venueId!}));expect(reads).toBe(before);
  status=null;await click("Try again");expect(container.textContent).toContain(candidate.wineName);
 });
 it("503, keeps them",async()=>{status=503;await act_();expect(container.textContent).toContain(candidate.wineName);expect(container.textContent).toContain("sealed bottle");if(name!==facts[0])expect(container.querySelector('[role="alert"]')).not.toBeNull();});
});
describe("a stock check that takes too long",()=>{
 it("is given up after 15 seconds, and a reply after that changes nothing",async()=>{
  vi.useFakeTimers();try{hold=true;await click("Check stock again");await act(async()=>{await vi.advanceTimersByTimeAsync(14_999);});expect(container.querySelector('[role="alert"]')).toBeNull();
   await act(async()=>{await vi.advanceTimersByTimeAsync(1);});expect(container.querySelector('[role="alert"]')).not.toBeNull();const before=container.innerHTML;
   await act(async()=>{release();await vi.advanceTimersByTimeAsync(10);});expect(container.innerHTML).toBe(before);expect(container.textContent).not.toContain("Continue to service");
  }finally{vi.useRealTimers();}
 });
});

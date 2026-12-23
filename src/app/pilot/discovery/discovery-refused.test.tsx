import { act,createElement,type ReactNode } from "react";
import { createRoot,type Root } from "react-dom/client";
import { beforeEach,afterEach,describe,it,expect,vi } from "vitest";
import { scope,candidate } from "@/domains/pilot/advice/fixtures.test-helper";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
vi.mock("next/navigation",()=>({useRouter:()=>({push:vi.fn()})}));
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const {children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
import { DiscoveryClient } from "./discovery-client";
const workspace={scope,title:"Authorized venue",observedAt:"2026-10-11T12:00:00Z",canAssertFacts:true,providerStatus:"configured",candidates:[candidate]};
let root:Root;let container:HTMLDivElement;let status:number|null;let reads:number;
beforeEach(async()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});
 status=null;reads=0;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")reads++;return status===null?Response.json(workspace):Response.json({message:"x"},{status});}));
 container=document.createElement("div");document.body.append(container);root=createRoot(container);await act(async()=>root.render(<DiscoveryClient/>));expect(container.textContent).toContain(candidate.wineName);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
async function click(label:string){const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent===label);if(!b)throw new Error(`Missing ${label}`);await act(async()=>b.click());}
const actions:[string,()=>Promise<void>][]=[
 ["a stock check",()=>click("Check stock again")],
 ["a refresh behind the screen",()=>act(async()=>emitProposalChanged({businessId:scope.tenantId,venueId:scope.venueId!}))],
 ["a request for advice",async()=>{const words=container.querySelector("textarea")!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(words,"Dinner");words.dispatchEvent(new Event("input",{bubbles:true}));});await act(async()=>container.querySelector<HTMLInputElement>('article input[type="checkbox"]')!.click());await act(async()=>container.querySelector<HTMLInputElement>('input[aria-label="Consent to share this request with Typesafe JEV"]')!.click());await click("Get advice");}],
];
const refusals:[number,string][]=[[401,"Sign in to see the wines in stock."],[403,"This account can't see stock here."]];
describe.each(actions)("Discover when %s is answered",(_name,act_)=>{
 it.each(refusals)("%i, takes the stock, counts and facts off the screen and says why",async(code,words)=>{
  status=code;await act_();
  expect(container.textContent).toContain(words);expect(container.querySelector("article")).toBeNull();
  for(const gone of [candidate.wineName,candidate.producerName,"sealed bottle","Syrah",workspace.title])expect(container.textContent).not.toContain(gone);
  // The same answer would come back, so coming online again doesn't ask by itself.
  const before=reads;await act(async()=>window.dispatchEvent(new Event("online")));expect(reads).toBe(before);
  status=null;await click("Try again");expect(container.textContent).toContain(candidate.wineName);
 });
 it("503, keeps them",async()=>{status=503;await act_();expect(container.textContent).toContain(candidate.wineName);expect(container.textContent).toContain("sealed bottle");expect(container.querySelector('[role="alert"]')).not.toBeNull();});
});

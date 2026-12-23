import { describe,it,expect,vi } from "vitest";
import { evaluateStockAdvice,decisionInput,evidenceStatus } from "./evaluate";
import { adviceLabelBinding,type AdviceCandidate,type AdviceRequest } from "./contract";
import { candidate,request,id } from "./fixtures.test-helper";
import { createTypeSafeJevClient } from "@/adapters/llm/typesafe-jev";
const wine=(n:number,name:string,facts:Partial<AdviceCandidate["evidence"][number]["facts"]>[]):AdviceCandidate=>({...candidate,packageId:id(n),wineName:name,evidence:facts.map((f,i)=>({...candidate.evidence[0],packageId:id(n),assertionId:id(n*10+i),facts:{...candidate.evidence[0].facts,...f}}))});
const ask=(wines:AdviceCandidate[],task:AdviceRequest["task"]="pairing"):AdviceRequest=>({...request,task,context:wines.map(c=>({packageId:c.packageId,assertionIds:c.evidence.map(e=>e.assertionId),labelBinding:adviceLabelBinding(c)}))});
const picks=(choice:string)=>vi.fn().mockResolvedValue({status:"ok" as const,model:"jev-latest",answerKey:"pairing",choice,confidence:.95,probabilities:{[choice]:.95,uncertain:.05},usage:{inputTokens:1,outputTokens:1},elapsedMs:1,cost:{status:"unknown" as const,reason:"no_verified_rate" as const}});
describe("stock-aware typed decisions",()=>{
 it("abstains without calling a model for missing or contradictory owner evidence",async()=>{const choose=vi.fn();for(const c of [{...candidate,evidence:[]},{...candidate,evidence:[...candidate.evidence,{...candidate.evidence[0],assertionId:id(10),facts:{...candidate.evidence[0].facts,body:"light" as const}}]}]){const r=await evaluateStockAdvice({choose},{...request,context:[{packageId:c.packageId,assertionIds:c.evidence.map(e=>e.assertionId),labelBinding:adviceLabelBinding(c)}]},[c]);expect(r.status).toBe("manual_review");}expect(choose).not.toHaveBeenCalled();});
 it("consent is mandatory and binds only the exact displayed sources and packages",async()=>{const choose=vi.fn();await expect(evaluateStockAdvice({choose},{...request,consent:false} as never,[candidate])).rejects.toThrow();expect((await evaluateStockAdvice({choose},request,[{...candidate,evidence:[...candidate.evidence,{...candidate.evidence[0],assertionId:id(11)}]}])).reason).toBe("context_changed");expect((await evaluateStockAdvice({choose},request,[])).reason).toBe("context_changed");expect(choose).not.toHaveBeenCalled();});
 it("maps wine_N to an actual authorized package and serializes no scope/count/source references",async()=>{const provider={status:"ok" as const,model:"jev-latest",answerKey:"pairing",choice:"wine_0",confidence:.95,probabilities:{wine_0:.95,uncertain:.05},usage:{inputTokens:1,outputTokens:1},elapsedMs:1,cost:{status:"unknown" as const,reason:"no_verified_rate" as const}};const choose=vi.fn().mockResolvedValue(provider);const result=await evaluateStockAdvice({choose},request,[candidate]);expect(result.packageId).toBe(candidate.packageId);expect(choose.mock.calls[0][1]).toEqual({allowPrivateContext:true});const serialized=JSON.stringify(decisionInput(request,[candidate]));for(const forbidden of [candidate.packageId,request.scope.tenantId,candidate.evidence[0].sourceRef,"sealedPackages","location","cost","Bearer"]){expect(serialized).not.toContain(forbidden);}expect(serialized).toContain("2026-10-10");});
 it("retains a truthful missing-token fallback and rejects unrecognized provider choices",async()=>{const transport=vi.fn();const fallback=await evaluateStockAdvice(createTypeSafeJevClient({transport}),request,[candidate]);expect(fallback.status).toBe("unavailable");expect(fallback.reason).toBe("missing_token");expect(fallback.packageId).toBeNull();expect(fallback.seller).toBe("unavailable");expect(transport).not.toHaveBeenCalled();});
 it("does not disclose renamed labels or legacy unbound previews to the provider",async()=>{
  const choose=vi.fn();for(const changed of [{...candidate,wineName:"Renamed after consent"},{...candidate,producerName:"Renamed producer"}]){
   expect((await evaluateStockAdvice({choose},request,[changed])).reason).toBe("context_changed");
  }
  const legacy={...request,context:request.context.map(({labelBinding:_unused,...rest})=>rest)};
  expect((await evaluateStockAdvice({choose},legacy,[candidate])).reason).toBe("context_changed");expect(choose).not.toHaveBeenCalled();
 });

 it("ranks the ready wines, names the one it left out and keeps that wine's data from the provider",async()=>{
  const conflicting=wine(20,"Disputed bottle",[{body:"full"},{body:"light"}]);const bare={...wine(21,"Unrecorded bottle",[]),producerName:"Unrecorded producer"};const ready=wine(22,"Ready bottle",[{}]);
  const choose=picks("wine_0");const result=await evaluateStockAdvice({choose},ask([conflicting,bare,ready]),[conflicting,bare,ready]);
  expect(result).toMatchObject({status:"recommendation",packageId:ready.packageId,candidatePackageIds:[ready.packageId],supportingAssertionIds:[id(220)]});
  expect(result.excluded).toEqual([{packageId:conflicting.packageId,reason:"conflicting_evidence"},{packageId:bare.packageId,reason:"missing_evidence"}]);
  expect(choose).toHaveBeenCalledTimes(1);const sent=JSON.stringify(choose.mock.calls[0]);expect(sent).toContain("Ready bottle");
  for(const hidden of ["Disputed bottle","Unrecorded","wine_1"])expect(sent).not.toContain(hidden);
 });
 it("asks for review without a provider call when no chosen wine is ready, and says which kind of gap it is",async()=>{
  const conflicting=wine(20,"Disputed bottle",[{body:"full"},{body:"light"}]);const bare=wine(21,"Unrecorded bottle",[]);const choose=vi.fn();
  for(const [wines,reason] of [[[conflicting],"conflicting_evidence"],[[bare],"missing_evidence"],[[conflicting,bare],"no_wine_ready"],[[],"no_wines_chosen"]] as const){
   const result=await evaluateStockAdvice({choose},ask([...wines]),[...wines]);
   expect(result).toMatchObject({status:"manual_review",reason,packageId:null,candidatePackageIds:[],supportingAssertionIds:[]});expect(result.excluded).toHaveLength(wines.length);
  }
  expect(choose).not.toHaveBeenCalled();
 });
 it("lists every record whose facts were sent, and none whose facts were left out",async()=>{
  const support=async(w:ReturnType<typeof wine>,task:"pairing"|"occasion"="pairing")=>{const choose=picks("wine_0");const r=await evaluateStockAdvice({choose},{...ask([w]),task},[w]);return {ids:r.supportingAssertionIds,sent:JSON.stringify(choose.mock.calls[0])};};
  const none={grapes:[],style:null,sweetness:null,body:null};
  const grapeOnly=await support(wine(24,"Two sources",[{grapes:[]},{...none,grapes:["Syrah"]}]));
  expect(grapeOnly.sent).toContain("Syrah");expect(grapeOnly.ids).toEqual([id(240),id(241)]);
  // Sweetness isn't needed for an occasion, but it is sent when the sources agree on it.
  const sweet=await support(wine(25,"Sweet source",[{grapes:[],sweetness:null},{...none,sweetness:"dry"}]),"occasion");
  expect(sweet.sent).toContain("dry");expect(sweet.ids).toEqual([id(250),id(251)]);
  const split=await support(wine(26,"Split",[{},{...none,grapes:["Merlot"]}]));
  expect(split.sent).not.toContain("Merlot");expect(split.ids).toEqual([id(260)]);
 });
 it("reports different grape lists as a note and still ranks the wine",async()=>{
  const blend=wine(23,"Blend",[{grapes:["Syrah"]},{grapes:["Syrah","Grenache"]}]);expect(evidenceStatus(blend,"pairing")).toBe("ready");
  const result=await evaluateStockAdvice({choose:picks("wine_0")},ask([blend]),[blend]);
  expect(result).toMatchObject({status:"recommendation",excluded:[],notes:[{packageId:blend.packageId,reason:"grapes_differ"}],supportingAssertionIds:[id(230),id(231)]});
 });
 it("judges only the facts the task needs",async()=>{
  const mixed=wine(24,"Sweetness disputed",[{sweetness:"dry"},{sweetness:"sweet"}]);
  expect(evidenceStatus(mixed,"pairing")).toBe("conflicting_evidence");expect(evidenceStatus(mixed,"occasion")).toBe("ready");
  const result=await evaluateStockAdvice({choose:picks("wine_0")},ask([mixed],"occasion"),[mixed]);
  expect(result).toMatchObject({status:"recommendation",notes:[{packageId:mixed.packageId,reason:"sweetness_differs"}]});
 });
 it("ranks a wine however many times it was recorded, and sends each agreed fact once",async()=>{
  const long=wine(25,"Long record",Array.from({length:100},()=>({grapes:["Syrah"]})));const choose=picks("wine_0");
  expect(await evaluateStockAdvice({choose},ask([long]),[long])).toMatchObject({status:"recommendation",packageId:long.packageId,excluded:[]});
  expect(JSON.parse(decisionInput(ask([long]),[long]).evidence[0].value)).toEqual([{facts:{style:"red",sweetness:"dry",body:"full",grapes:["Syrah"]},sources:[{sourceKind:"owner_tasting",observedAt:"2026-10-10T12:00:00Z"}]}]);
  const names=Array.from({length:20},(_,i)=>`${"Long grape name ".repeat(5)}${i}`);const wordy=wine(26,"Wordy record",[{grapes:names}]);
  expect(await evaluateStockAdvice({choose},ask([wordy]),[wordy])).toMatchObject({status:"recommendation"});
 });
 it("dates each fact by the records that state it",()=>{
  const nothing={style:null,sweetness:null,body:null,grapes:[]};
  const dated=(grapes:string[])=>{const base=wine(29,"Dated",[{grapes:[]},{...nothing,grapes}]);return{...base,evidence:base.evidence.map((e,i)=>({...e,observedAt:i?"2026-12-09T12:00:00Z":"2026-11-01T12:00:00Z"}))};};
  const sent=(w:AdviceCandidate)=>JSON.parse(decisionInput(ask([w]),[w]).evidence[0].value);
  const tasting={facts:{style:"red",sweetness:"dry",body:"full"},sources:[{sourceKind:"owner_tasting",observedAt:"2026-11-01T12:00:00Z"}]};
  expect(sent(dated(["Syrah"]))).toEqual([tasting,{facts:{grapes:["Syrah"]},sources:[{sourceKind:"owner_tasting",observedAt:"2026-12-09T12:00:00Z"}]}]);
  expect(sent(dated(Array.from({length:20},(_,i)=>`${"Long grape name ".repeat(5)}${i}`)))).toEqual([tasting]);
 });
 it("never sends a fact the sources disagree about",()=>{
  const blend=wine(27,"Blend",[{grapes:["Syrah"],sweetness:"dry"},{grapes:["Merlot"],sweetness:"sweet"}]);
  const sent=decisionInput(ask([blend],"occasion"),[blend]).evidence[0].value;
  for(const word of ["Syrah","Merlot","grapes","sweet","dry"])expect(sent).not.toContain(word);
  const same=wine(28,"Same grape",[{grapes:["Shiraz"]},{grapes:["Syrah 100%"]}]);
  expect(decisionInput(ask([same]),[same]).evidence[0].value).toContain("grapes");
 });
 it("still stops when stock changed for a wine that would have been left out",async()=>{
  const conflicting=wine(20,"Disputed bottle",[{body:"full"},{body:"light"}]);const ready=wine(22,"Ready bottle",[{}]);const choose=vi.fn();
  const result=await evaluateStockAdvice({choose},ask([conflicting,ready]),[ready]);
  expect(result).toMatchObject({status:"manual_review",reason:"context_changed",excluded:[]});expect(choose).not.toHaveBeenCalled();
 });
 it("names the container it was shown with, so a can and a bottle are not the same choice",()=>{
  const description=(packageKind?:string|null)=>decisionInput(request,[{...candidate,packageKind}]).candidates[0].description;
  expect(description("can")).toMatch(/750 ml can$/);expect(description("bag_in_box")).toMatch(/750 ml box$/);expect(description()).toMatch(/750 ml$/);
 });
});

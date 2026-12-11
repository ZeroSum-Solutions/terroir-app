import { describe,it,expect,vi } from "vitest";
import { evaluateStockAdvice,decisionInput } from "./evaluate";
import { adviceLabelBinding } from "./contract";
import { candidate,request,id } from "./fixtures.test-helper";
import { createTypeSafeJevClient } from "@/adapters/llm/typesafe-jev";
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

});

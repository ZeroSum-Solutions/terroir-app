import { describe,it,expect,vi } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { commitWineAssertion } from "./wine-advice-assert";
import { assertion,receipt,scope } from "@/domains/pilot/advice/fixtures.test-helper";
describe("wine facts RPC",()=>{
 it("passes exact immutable 0160 command using ledger actor and binds receipts",async()=>{const rpc=vi.fn().mockResolvedValue({data:receipt,error:null});expect(await commitWineAssertion({rpc} as unknown as ReceivingDb,assertion)).toEqual(receipt);expect(rpc).toHaveBeenCalledWith("pilot_assert_wine_facts",{p_tenant_id:scope.tenantId,p_venue_id:scope.venueId,p_operation_key:assertion.operationKey,p_command:assertion.command});rpc.mockResolvedValue({data:{...receipt,actorId:scope.actorUserId},error:null});await expect(commitWineAssertion({rpc} as unknown as ReceivingDb,assertion)).rejects.toThrow("assertion_uncertain");});
 it("distinguishes definitive rejected operations from denied/unknown outcomes for safe retries",async()=>{for(const [code,message] of [["22023","assertion_rejected"],["23505","assertion_rejected"],["42501","assertion_denied"],["08006","assertion_uncertain"]]){const rpc=vi.fn().mockResolvedValue({data:null,error:{code}});await expect(commitWineAssertion({rpc} as unknown as ReceivingDb,assertion)).rejects.toThrow(message);}});
 it("treats a wine that isn't approved here as a refusal, and any other denial as no clear answer",async()=>{
  // The function looks for an earlier save with this key before it checks the wine, so this answer proves nothing was saved.
  for(const [message,outcome] of [["WINE_FACTS_PACKAGE_DENIED","assertion_rejected"],["PHYSICAL_SCOPE_DENIED","assertion_denied"],["permission denied for function pilot_assert_wine_facts","assertion_denied"]]){const rpc=vi.fn().mockResolvedValue({data:null,error:{code:"42501",message}});await expect(commitWineAssertion({rpc} as unknown as ReceivingDb,assertion)).rejects.toThrow(outcome);}
 });
});

import { describe,it,expect,vi } from "vitest";
import type { ReceivingDb } from "./receiving-catalog";
import { commitWineAssertion } from "./wine-advice-assert";
import { assertion,receipt,scope } from "@/domains/pilot/advice/fixtures.test-helper";
describe("wine facts RPC",()=>{
 it("passes exact immutable 0160 command using ledger actor and binds receipts",async()=>{const rpc=vi.fn().mockResolvedValue({data:receipt,error:null});expect(await commitWineAssertion({rpc} as unknown as ReceivingDb,assertion)).toEqual(receipt);expect(rpc).toHaveBeenCalledWith("pilot_assert_wine_facts",{p_tenant_id:scope.tenantId,p_venue_id:scope.venueId,p_operation_key:assertion.operationKey,p_command:assertion.command});rpc.mockResolvedValue({data:{...receipt,actorId:scope.actorUserId},error:null});await expect(commitWineAssertion({rpc} as unknown as ReceivingDb,assertion)).rejects.toThrow("assertion_uncertain");});
 it("distinguishes definitive rejected operations from denied/unknown outcomes for safe retries",async()=>{for(const [code,message] of [["22023","assertion_rejected"],["23505","assertion_rejected"],["42501","assertion_denied"],["08006","assertion_uncertain"]]){const rpc=vi.fn().mockResolvedValue({data:null,error:{code}});await expect(commitWineAssertion({rpc} as unknown as ReceivingDb,assertion)).rejects.toThrow(message);}});
});

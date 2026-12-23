import type { ReceivingDb } from "./receiving-catalog";
import { ReceiptMismatchError } from "./receipt-mismatch";
import { assertionReceiptSchema, matchesAssertion, type AssertionRequest } from "@/domains/pilot/advice/contract";
export async function commitWineAssertion(client: ReceivingDb, request: AssertionRequest) {
  const { data, error } = await client.rpc("pilot_assert_wine_facts", { p_tenant_id:request.scope.tenantId,p_venue_id:request.scope.venueId,p_operation_key:request.operationKey,p_command:request.command });
  // Raised only after the function found no earlier save with this key, so nothing was saved and sending again can't change that.
  if (error?.code === "42501" && error.message === "WINE_FACTS_PACKAGE_DENIED") throw new Error("assertion_rejected");
  if (error) throw new Error(error.code === "42501" ? "assertion_denied" : ["22023","23505"].includes(error.code ?? "") ? "assertion_rejected" : "assertion_uncertain");
  if (!matchesAssertion(request,data)) throw new ReceiptMismatchError("assertion_uncertain"); return assertionReceiptSchema.parse(data);
}

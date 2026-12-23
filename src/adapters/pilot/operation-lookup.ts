import type { CustodyScope } from "@/domains/custody/contract";
import { operationAnswerSchema, type OperationAnswer } from "@/domains/custody/operation-lookup";
import type { ReceivingDb } from "./receiving-catalog";

/**
 * Whether the signed-in person's own entry with this key is recorded at this venue. The database checks access,
 * and an entry the person may no longer see is "not recorded yet" too.
 * Throws whenever it can't tell, also where migration 0190 is not applied: a failed read is never "not recorded yet".
 */
export async function readPilotOperation(client: ReceivingDb, scope: CustodyScope, operationKey: string): Promise<OperationAnswer> {
  const { data, error } = await client.rpc("pilot_read_operation", {
    p_business_id: scope.tenantId, p_venue_id: scope.venueId, p_operation_key: operationKey,
  });
  const answer = operationAnswerSchema.safeParse(data);
  if (error || !answer.success) throw new Error("operation_lookup_unavailable", { cause: error ?? answer.error });
  return answer.data;
}

import { batchRequestSchema, matchBatchReceipt, type BatchReceipt, type BatchRequest } from "@/domains/custody/batch-move";
import type { ReceivingDb } from "./receiving-catalog";

export type BatchFailure = "batch_denied" | "batch_review_required" | "batch_rejected" | "batch_uncertain";
export class BatchCommandError extends Error {
  constructor(public readonly code: BatchFailure) { super(code); this.name = "BatchCommandError"; }
}

function failure(code: string | undefined): BatchFailure {
  if (code === "42501") return "batch_denied";
  // The source count changed since the screen was read. Nothing was written.
  if (code === "PT409") return "batch_review_required";
  return ["22023", "23505", "23514"].includes(code ?? "") ? "batch_rejected" : "batch_uncertain";
}
// Migration 0184 closed both commands to everyone, so today every call ends as batch_denied. 0184 says what must be fixed
// before the batch screens open them again.
export async function commitBatch(client: ReceivingDb, value: BatchRequest): Promise<BatchReceipt> {
  const request = batchRequestSchema.parse(value);
  const { data, error } = await client.rpc(
    request.action === "setup" ? "pilot_materialize_bottles_batch" : "pilot_commit_batch_move",
    { p_tenant_id: request.scope.tenantId, p_venue_id: request.scope.venueId, p_operation_key: request.operationKey, p_command: request.command });
  if (error) throw new BatchCommandError(failure(error.code));
  const receipt = matchBatchReceipt(request, data);
  // The command may have committed, so an answer that does not match is unknown, never refused.
  if (!receipt) throw new BatchCommandError("batch_uncertain");
  return receipt;
}

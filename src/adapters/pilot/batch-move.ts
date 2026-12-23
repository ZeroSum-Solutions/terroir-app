import { batchRequestSchema, matchBatchReceipt, type BatchReceipt, type BatchRequest } from "@/domains/custody/batch-move";
import type { ReceivingDb } from "./receiving-catalog";

export type BatchFailure = "batch_denied" | "batch_review_required" | "batch_rejected" | "batch_uncertain";
export class BatchCommandError extends Error {
  constructor(public readonly code: BatchFailure) { super(code); this.name = "BatchCommandError"; }
}
type BatchArguments = { p_tenant_id: string; p_venue_id: string; p_operation_key: string; p_command: BatchRequest["command"] };
/** The two commands of migration 0178, named here until the generated database types carry them. */
type BatchRpc = { rpc(name: "pilot_materialize_bottles_batch" | "pilot_commit_batch_move", args: BatchArguments): PromiseLike<{ data: unknown; error: { code?: string } | null }> };

function failure(code: string | undefined): BatchFailure {
  if (code === "42501") return "batch_denied";
  // The source count changed since the screen was read. Nothing was written.
  if (code === "PT409") return "batch_review_required";
  return ["22023", "23505", "23514"].includes(code ?? "") ? "batch_rejected" : "batch_uncertain";
}
export async function commitBatch(client: ReceivingDb, value: BatchRequest): Promise<BatchReceipt> {
  const request = batchRequestSchema.parse(value);
  const { data, error } = await (client as unknown as BatchRpc).rpc(
    request.action === "setup" ? "pilot_materialize_bottles_batch" : "pilot_commit_batch_move",
    { p_tenant_id: request.scope.tenantId, p_venue_id: request.scope.venueId, p_operation_key: request.operationKey, p_command: request.command });
  if (error) throw new BatchCommandError(failure(error.code));
  const receipt = matchBatchReceipt(request, data);
  // The command may have committed, so an answer that does not match is unknown, never refused.
  if (!receipt) throw new BatchCommandError("batch_uncertain");
  return receipt;
}

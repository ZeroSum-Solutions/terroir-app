import { createAuthorityAdapter, ReceivingAdapterError, type ReceivingDb } from "./receiving-catalog";
import { mapCommitError, toOperationResult } from "./receiving-ledger";
import { privateCostRecordSchema, costDraftWriteSchema, preparedCostSubmissionSchema } from "@/domains/pilot/receiving/cost-contract";
import type { ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import type { z } from "zod";

export async function canReceiveCost(client: ReceivingDb, scope: ReceivingScope, actorId: string): Promise<boolean> {
  return (await createAuthorityAdapter(client).decide({ ...scope, actorId, required: ["can_receive", "enter_cost", "view_cost"] })).allowed;
}
function record(value: unknown, scope: ReceivingScope) {
  const parsed = privateCostRecordSchema.safeParse(value);
  if (!parsed.success || JSON.stringify(parsed.data.scope) !== JSON.stringify(scope)) throw new ReceivingAdapterError("cost_record_unreadable");
  return parsed.data;
}
export async function readCostRecord(client: ReceivingDb, scope: ReceivingScope, id: string | null) {
  const { data, error } = await client.rpc("pilot_read_receiving_cost_draft", { p_business_id: scope.businessId, p_venue_id: scope.venueId, p_id: id });
  if (error) throw mapCommitError(error);
  if (data === null) return null;
  const result = record(data, scope);
  if (id !== null && result.id !== id) throw new ReceivingAdapterError("cost_record_mismatch");
  return result;
}
export async function writeCostRecord(client: ReceivingDb, scope: ReceivingScope, input: z.infer<typeof costDraftWriteSchema>) {
  const command = costDraftWriteSchema.parse(input);
  const { data, error } = await client.rpc("pilot_write_receiving_cost_draft", {
    p_business_id: scope.businessId, p_venue_id: scope.venueId, p_id: command.id,
    p_expected_revision: command.expectedRevision, p_action: command.action,
    p_value: command.action === "save" ? command.draft : command.action === "prepare" ? command.submission : null,
  });
  if (error) throw mapCommitError(error);
  const result = record(data, scope);
  const matching = command.action === "save"
    ? result.state === "draft" && JSON.stringify(result.draft) === JSON.stringify(command.draft)
    : command.action === "prepare" ? (result.state === "prepared" || result.state === "recorded") && JSON.stringify(result.submission) === JSON.stringify(command.submission)
      : result.state === "abandoned";
  if (result.id !== command.id || !matching || ![command.expectedRevision, command.expectedRevision + 1].includes(result.revision)) throw new ReceivingAdapterError("cost_record_mismatch");
  return result;
}
export async function commitPreparedCost(client: ReceivingDb, scope: ReceivingScope,
  reference: { id: string; revision: number }, submission: z.infer<typeof preparedCostSubmissionSchema>) {
  const exact = preparedCostSubmissionSchema.parse(submission);
  const { data, error } = await client.rpc("pilot_commit_prepared_receiving_cost", {
    p_business_id: scope.businessId, p_venue_id: scope.venueId, p_id: reference.id,
    p_revision: reference.revision, p_submission: exact,
  });
  if (error) throw mapCommitError(error);
  const result = toOperationResult(data);
  if (result.kind !== "receive" || !result.receiptId || result.reversedReceiptId !== null
    || result.eventIds.length !== 1 || result.operationKey !== exact.operationKey) throw new ReceivingAdapterError("cost_commit_mismatch");
  return { status: "committed" as const, result };
}

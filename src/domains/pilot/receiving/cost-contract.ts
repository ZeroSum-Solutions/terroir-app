import { z } from "zod";
import { costCurrencySchema, parseReceiptCost, receiptCostSchema, type CostCurrency } from "./cost";
import { receivingDraftSchema, receivingScopeSchema, receivingId, receiptSubmissionSchema, type ReceivingDraft } from "./review-draft";
export const costDraftSchema = receivingDraftSchema.extend({ version: z.literal(2), costAmount: z.string().max(24),
  costCurrency: costCurrencySchema, costConfirmed: z.boolean() });
export type CostDraft = z.infer<typeof costDraftSchema>;
export const preparedCostSubmissionSchema = receiptSubmissionSchema.omit({ costRecord: true }).extend({ cost: receiptCostSchema.nullable() });
export const privateCostRecordSchema = z.strictObject({ version: z.literal(1), id: receivingId,
  revision: z.number().int().min(1).max(2147483647), state: z.enum(["draft", "prepared", "recorded", "abandoned"]),
  scope: receivingScopeSchema, draft: costDraftSchema, submission: preparedCostSubmissionSchema.nullable(),
}).superRefine((record, context) => {
  if (JSON.stringify(record.scope) !== JSON.stringify(record.draft.scope)) context.addIssue({ code: "custom", message: "cost_scope_mismatch" });
  if (record.state === "prepared" || record.state === "recorded") {
    const draft = record.draft, submission = record.submission;
    let parsedCost; try { parsedCost = parseReceiptCost(draft.costAmount, draft.costCurrency); } catch { context.addIssue({ code: "custom", message: "cost_invalid" }); return; }
    if (!draft.attempt || !draft.costConfirmed || !submission || submission.expectedActorUserId !== record.scope.actorUserId
      || submission.operationKey !== draft.attempt.operationKey || submission.approvalId !== draft.attempt.candidate.approvalId
      || submission.packageId !== draft.attempt.candidate.packageId || submission.packageVolumeMl !== draft.attempt.candidate.volumeMl
      || String(submission.packageCount) !== String(Number(draft.packageCount)) || submission.sourceRef !== draft.sourceRef.trim()
      || JSON.stringify(submission.cost ?? null) !== JSON.stringify(parsedCost)) context.addIssue({ code: "custom", message: "cost_prepared_binding_mismatch" });
  } else if (record.submission !== null) context.addIssue({ code: "custom", message: "cost_unprepared_submission" });
});
export type PrivateCostRecord = z.infer<typeof privateCostRecordSchema>;
/** The currency is always given: the venue's own, or the one a person chose. */
export function upgradeCostDraft(draft: ReceivingDraft, costCurrency: CostCurrency): CostDraft {
  return costDraftSchema.parse({ ...draft, version: 2, costAmount: "", costCurrency, costConfirmed: false });
}
export function costFreeDraft(draft: CostDraft): ReceivingDraft {
  return receivingDraftSchema.parse({ version: 1, scope: draft.scope, query: draft.query, packageCount: draft.packageCount, sourceRef: draft.sourceRef, attempt: draft.attempt });
}
export const costDraftWriteSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("save"), id: receivingId, expectedRevision: z.number().int().min(0).max(2147483646), draft: costDraftSchema }),
  z.strictObject({ action: z.literal("prepare"), id: receivingId, expectedRevision: z.number().int().min(1).max(2147483646), submission: preparedCostSubmissionSchema }),
  z.strictObject({ action: z.literal("abandon"), id: receivingId, expectedRevision: z.number().int().min(1).max(2147483646) }),
]);

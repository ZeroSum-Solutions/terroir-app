import { z } from "zod";
import { canonicalBatchRequest, matchBatchReceipt, type BatchReceipt, type BatchRequest } from "@/domains/custody/batch-move";
import { custodyId, custodyScopeSchema, sameScope } from "@/domains/custody/contract";
import { scopeQuery } from "../physical-client-api";

export type BatchOutcome = { status: "confirmed"; receipt: BatchReceipt }
  /** Known not to have been recorded: stock changed, or the request was refused. */
  | { status: "review" | "rejected" }
  /** Refused before any write. On a first send nothing was recorded; on a repeat it says nothing about the first. */
  | { status: "refused" } | { status: "uncertain" };
const answerSchema = z.strictObject({ actorUserId: custodyId, scope: custodyScopeSchema, canonicalRequest: z.string(), receipt: z.unknown() });

export async function submitBatch(request: BatchRequest): Promise<BatchOutcome> {
  try {
    const body = canonicalBatchRequest(request);
    const response = await fetch(`/api/pilot/places/batch${scopeQuery({ businessId: request.scope.tenantId, venueId: request.scope.venueId })}`,
      { method: "POST", headers: { "content-type": "application/json" }, body, cache: "no-store" });
    if ([400, 401, 403, 413].includes(response.status)) return { status: "refused" };
    const value: unknown = await response.json();
    if (response.status === 409) {
      const refused = z.object({ code: z.enum(["batch_review_required", "batch_rejected"]) }).safeParse(value);
      return refused.success ? { status: refused.data.code === "batch_rejected" ? "rejected" : "review" } : { status: "uncertain" };
    }
    const answer = answerSchema.safeParse(value);
    if (!response.ok || !answer.success || answer.data.actorUserId !== request.actorUserId || !sameScope(answer.data.scope, request.scope)
      || answer.data.canonicalRequest !== body) return { status: "uncertain" };
    const receipt = matchBatchReceipt(request, answer.data.receipt);
    return receipt ? { status: "confirmed", receipt } : { status: "uncertain" };
  } catch { return { status: "uncertain" }; }
}

import { z } from "zod";
import { canonicalBatchRequest, matchBatchReceipt, type BatchReceipt, type BatchRequest } from "@/domains/custody/batch-move";
import { custodyId, custodyScopeSchema, sameScope } from "@/domains/custody/contract";
import { scopeQuery } from "../physical-client-api";

export type BatchOutcome = { status: "confirmed"; receipt: BatchReceipt }
  /** Known not to have been recorded: stock changed, or the request was refused. */
  | { status: "review" | "rejected" }
  /**
   * Refused before any write. On a first send nothing was recorded; on a repeat it says nothing about the first.
   * "denied": this person may not do this any more. "signed-out": signing in again is enough. "other": the server won't take it.
   */
  | { status: "refused"; why: "denied" | "signed-out" | "other" } | { status: "uncertain" };
const answerSchema = z.strictObject({ actorUserId: custodyId, scope: custodyScopeSchema, canonicalRequest: z.string(), receipt: z.unknown() });
const codeOf = async (response: Response) => { try { return z.object({ code: z.string() }).parse(await response.json()).code; } catch { return null; } };

/** Weak Wi-Fi can leave a request open for minutes. After this long nothing is known: the request stays kept, and can be checked again. */
export const BATCH_LIMIT_MS = 30_000;

/** The request leaves in the same moment this is called, so a caller can check what is kept right before it. */
export function submitBatch(request: BatchRequest, limitMs = BATCH_LIMIT_MS): Promise<BatchOutcome> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<BatchOutcome>(resolve => { timer = setTimeout(() => { resolve({ status: "uncertain" }); stop.abort(); }, limitMs); });
  return Promise.race([send(request, stop.signal), late]).finally(() => clearTimeout(timer));
}
async function send(request: BatchRequest, signal: AbortSignal): Promise<BatchOutcome> {
  try {
    const body = canonicalBatchRequest(request);
    const response = await fetch(`/api/pilot/places/batch${scopeQuery({ businessId: request.scope.tenantId, venueId: request.scope.venueId })}`,
      { method: "POST", headers: { "content-type": "application/json" }, body, cache: "no-store", signal });
    if (response.status === 401) return { status: "refused", why: "signed-out" };
    if (response.status === 403) return { status: "refused", why: await codeOf(response) === "batch_denied" ? "denied" : "other" };
    if ([400, 413].includes(response.status)) return { status: "refused", why: "other" };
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

import { z } from "zod";
import { readFetch } from "@/lib/pilot/read-fetch";
import { correctionSubmissionSchema, matchingCorrection, operationResultViewSchema, type CorrectionSubmission } from "@/domains/pilot/receiving/history";
import { ALL_RECEIPTS, historyRequestParams, receiptHistoryPageSchema, type HistoryFilter, type ReceiptHistoryPage } from "@/domains/pilot/receiving/history-page";
import { receivingScopeSchema, type ReceivingScope } from "@/domains/pilot/receiving/review-draft";
export function receivingScopeQuery(scope: { businessId: string; venueId: string }) { return `?businessId=${encodeURIComponent(scope.businessId)}&venueId=${encodeURIComponent(scope.venueId)}`; }
/** The server read the request and refused it. Its message says what to change. */
export class HistoryRefusal extends Error {}
/** Signed out, or no longer allowed to read this venue's receipts. */
export class HistoryDenied extends Error {}
/** One page of receipts, newest first: the first page, or the one a cursor points at. */
export async function loadReceiptHistory(scope: ReceivingScope, signal?: AbortSignal,
  request: { filter: HistoryFilter; cursor: string | null } = { filter: ALL_RECEIPTS, cursor: null }): Promise<ReceiptHistoryPage> {
  const extra = historyRequestParams(request.filter, request.cursor).toString();
  const response = await readFetch(`/api/pilot/receiving/history${receivingScopeQuery(scope)}${extra ? `&${extra}` : ""}`, { cache: "no-store", signal });
  if (response.status === 400) {
    const refusal = z.object({ message: z.string() }).safeParse(await response.json().catch(() => null));
    if (refusal.success) throw new HistoryRefusal(refusal.data.message);
  }
  if (response.status === 401 || response.status === 403) throw new HistoryDenied("history_denied");
  if (!response.ok) throw new Error("history_unavailable"); const value = receiptHistoryPageSchema.parse(await response.json());
  const ids = new Set(value.rows.map((row) => row.receiptId));
  if (JSON.stringify(value.scope) !== JSON.stringify(scope) || value.rows.some((row) => row.businessId !== scope.businessId || row.venueId !== scope.venueId)
    || value.costs?.some((cost) => !ids.has(cost.receiptId))) throw new Error("history_scope_mismatch"); return value;
}
const acknowledgementSchema = z.strictObject({ scope: receivingScopeSchema, canonicalSubmission: z.string(), status: z.literal("committed"), result: operationResultViewSchema });
const rejectedCodes = new Set(["STOCK_OPERATION_CONFLICT", "STOCK_ALREADY_REVERSED", "STOCK_REVERSAL_UNAVAILABLE", "STOCK_RECEIPT_UNAVAILABLE", "STOCK_APPROVAL_UNAVAILABLE"]);
export async function submitCorrection(scope: ReceivingScope, value: CorrectionSubmission): Promise<{ kind: "confirmed"; result: z.infer<typeof operationResultViewSchema> } | { kind: "invalid" } | { kind: "rejected" | "uncertain"; access?: "signed-out" | "denied" }> {
  try { const submission = correctionSubmissionSchema.parse(value); const body = JSON.stringify(submission);
    const response = await fetch(`/api/pilot/receiving/correction${receivingScopeQuery(scope)}`, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body });
    const result: unknown = await response.json().catch(() => null);
    if (response.status === 409) { const code = z.object({ code: z.string() }).safeParse(result); if (code.success && rejectedCodes.has(code.data.code)) return { kind: "rejected" }; }
    // The server stopped before the ledger. That says nothing about an earlier send of the same correction.
    if (response.status === 400 && z.object({ code: z.literal("STOCK_COMMAND_INVALID") }).safeParse(result).success) return { kind: "invalid" };
    if (response.status === 401 || response.status === 403) return { kind: "uncertain", access: response.status === 401 ? "signed-out" : "denied" };
    if (!response.ok) return { kind: "uncertain" };
    const ack = acknowledgementSchema.safeParse(result);
    return ack.success && JSON.stringify(ack.data.scope) === JSON.stringify(scope) && ack.data.canonicalSubmission === body && matchingCorrection(submission, ack.data.result)
      ? { kind: "confirmed", result: ack.data.result } : { kind: "uncertain" };
  } catch { return { kind: "uncertain" }; }
}

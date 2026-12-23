import { isFinishedReceipt, isRecordedReceipt } from "@/domains/pilot/receiving/delivery-storage";
import { readReceivingDraft, receivingScopeSchema, saveReceivingDraft, type ReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import { completePendingReceipt, readPendingReceipt, type PendingReceipt } from "./pending-receipt";
import type { PilotScopeView } from "./receiving-api";

/** What this browser kept for one person and venue. Without a `draft` the browser can't keep or read entries at all. */
export type SavedEntries = { draft: ReceivingDraft | null; pending: PendingReceipt | null; blocked: boolean };

export function readSavedEntries(scope: PilotScopeView): SavedEntries {
  let saved = readPendingReceipt(scope), draft: ReceivingDraft | null = null;
  try {
    const partition = receivingScopeSchema.parse({ actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId });
    const blank: ReceivingDraft = { version: 1, scope: partition, query: "", packageCount: "1", sourceRef: "", attempt: null };
    // A copy the browser failed to clear, of a receipt the list already shows in stock, would hold up every other receipt.
    if (saved.kind === "pending" && isRecordedReceipt(partition, saved.operation.submission.operationKey) && completePendingReceipt(scope, saved.operation)) saved = { kind: "none" };
    let kept = readReceivingDraft(partition) ?? blank;
    // The list already shows this receipt as finished, so an entry the browser failed to clear must not come back as unfinished.
    if (kept.attempt && saved.kind !== "pending" && isFinishedReceipt(partition, kept.attempt.operationKey)) { kept = blank; saveReceivingDraft(blank); }
    draft = kept;
  } catch { /* Said by the caller: no draft means the browser can't keep one. */ }
  return { draft, pending: saved.kind === "pending" ? saved.operation : null, blocked: draft === null || saved.kind === "blocked" };
}

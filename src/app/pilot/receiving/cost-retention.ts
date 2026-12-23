import { parseReceiptCost } from "@/domains/pilot/receiving/cost";
import { costDraftSchema, type CostDraft, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import type { ReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import type { CostPointer } from "./cost-api";
import type { ReceiptSubmission } from "./receiving-api";

const text = (draft: CostDraft) => JSON.stringify(costDraftSchema.parse(draft));
const price = (draft: CostDraft | null | undefined) => draft && draft.costAmount.trim() ? `${draft.costAmount.trim()} ${draft.costCurrency}` : "";
const base = (draft: ReceivingDraft | CostDraft) => JSON.stringify([draft.query, draft.packageCount, draft.sourceRef, draft.attempt]);

/** A price that was typed but never kept: nothing goes to the server until the person says the price is right. */
export function hasUnsavedPrice(draft: CostDraft | null, record: PrivateCostRecord | null): boolean {
  return draft !== null && (record === null || record.state === "draft") && price(draft) !== price(record?.draft);
}

/** Puts the receipt's own details under a cost. A cost was checked for the details it had, so different ones need another look. */
export function rebaseCost(draft: CostDraft, receipt: ReceivingDraft): CostDraft {
  if (base(draft) === base(receipt)) return draft;
  return { ...draft, query: receipt.query, packageCount: receipt.packageCount, sourceRef: receipt.sourceRef, attempt: receipt.attempt, costConfirmed: false };
}

/**
 * The receipt under a cost that comes back from the server. This browser keeps every change to the wine, the count and
 * the invoice number at once, and the server only hears of them with a checked price. So what this browser kept wins,
 * unless another browser saved the cost since. A price that is still open comes back unticked: taking a tick away, or
 * typing over a ticked price, never reaches the server, so its tick may be one the person already took back.
 */
export function recoveredCost(record: PrivateCostRecord, pointer: CostPointer | null, kept: ReceivingDraft | null): CostDraft {
  if (record.state !== "draft") return record.draft;
  const unticked = { ...record.draft, costConfirmed: false };
  if (!kept) return unticked;
  const here = pointer ? pointer.id === record.id && pointer.revision === record.revision && Boolean(kept.query || kept.attempt || kept.sourceRef)
    : kept.attempt !== null && kept.attempt.operationKey === record.draft.attempt?.operationKey;
  return here ? rebaseCost(unticked, kept) : unticked;
}

/** True when the cost was checked for exactly this receipt. Asked before the row is frozen: a cost for other details could never be sent with it. */
export function costFits(draft: CostDraft, submission: ReceiptSubmission): boolean {
  try { parseReceiptCost(draft.costAmount, draft.costCurrency); } catch { return false; }
  return draft.costConfirmed && draft.attempt?.operationKey === submission.operationKey && draft.attempt.candidate.approvalId === submission.approvalId
    && draft.attempt.candidate.packageId === submission.packageId && draft.attempt.candidate.volumeMl === submission.packageVolumeMl
    && String(Number(draft.packageCount)) === String(submission.packageCount) && draft.sourceRef.trim() === submission.sourceRef;
}

/** True when a cost and a receipt are the same request for the same wine. */
export function isSameReceipt(cost: CostDraft, receipt: ReceivingDraft): boolean {
  const ours = cost.attempt, theirs = receipt.attempt;
  return ours?.operationKey === theirs?.operationKey && ours?.candidate.approvalId === theirs?.candidate.approvalId && ours?.candidate.packageId === theirs?.candidate.packageId;
}
/** A cost without a receipt it could still be saved with: `saved` when that receipt is finished, `moved` when the list on the screen has another one. */
export type StrayCost = "saved" | "moved";
export const STRAY: Record<StrayCost, string> = {
  saved: "A cost is still open for a receipt that is already finished. Discard the cost to go on.",
  moved: "A cost is still open for another receipt than the one on the screen. Discard the cost to go on.",
};
/** What to say when a price that was never kept goes with the receipt it was typed for. */
export function typedPriceDropped(draft: CostDraft, record: PrivateCostRecord | null): string | null {
  return hasUnsavedPrice(draft, record) && price(draft) ? `The cost you typed, ${price(draft)}, was for another receipt than the one on the screen now, so it was dropped.` : null;
}

/** True when an open cost belongs to another receipt than this one. Its price says nothing about this receipt, so it is never offered for it. */
export function isForOtherReceipt(conflict: PrivateCostRecord | null, draft: CostDraft | null): boolean {
  const theirs = conflict?.draft.attempt?.operationKey, ours = draft?.attempt?.operationKey;
  return theirs !== undefined && theirs !== ours;
}

/**
 * Whose copy the server has. `ours` is the last one this window knows, or one it sent without hearing back; only that may be
 * replaced without asking. `theirs` was written by another window since. `bound` belongs to a receipt that is being saved.
 */
export type RemoteCost = { kind: "missing" } | { kind: "gone" } | { kind: "bound" | "ours" | "theirs"; record: PrivateCostRecord };
export function readRemote(remote: PrivateCostRecord | null, mine: { id: string; known: PrivateCostRecord | null; sent: CostDraft | null; draft: CostDraft }): RemoteCost {
  if (!remote) return { kind: "missing" };
  if (remote.state === "abandoned") return { kind: "gone" };
  if (remote.state !== "draft") return { kind: "bound", record: remote };
  const ours = remote.id === mine.id && (mine.known !== null && remote.revision === mine.known.revision
    || text(remote.draft) === text(mine.draft) || mine.sent !== null && text(remote.draft) === text(mine.sent));
  return { kind: ours ? "ours" : "theirs", record: remote };
}

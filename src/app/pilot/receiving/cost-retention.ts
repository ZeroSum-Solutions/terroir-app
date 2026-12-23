import { parseReceiptCost } from "@/domains/pilot/receiving/cost";
import { costDraftSchema, type CostDraft, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { receivingScopeSchema, type ReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import { readCostPointer, readPrivateCost, type CostPointer } from "./cost-api";
import type { PilotScopeView, ReceiptSubmission } from "./receiving-api";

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

/**
 * Why a receipt must not go out without a cost, or null when it may. Another tab can add a cost to the same receipt, and
 * this tab only learns of it from the note that tab left in the browser. Asked right before a first send without a cost.
 */
export async function costElsewhere(scope: PilotScopeView, operationKey: string): Promise<string | null> {
  try {
    const partition = receivingScopeSchema.parse({ actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId });
    const pointer = readCostPointer(partition); if (!pointer) return null;
    const record = await readPrivateCost(partition, pointer.id); if (!record) throw new Error("cost_record_missing");
    return record.state !== "abandoned" && record.draft.attempt?.operationKey === operationKey
      ? "A cost was added to this receipt in another tab, so it wasn’t saved without it. Reload this page to see that cost." : null;
  } catch { return "We couldn’t check whether this receipt has a cost from another tab, so nothing was sent. Try again."; }
}

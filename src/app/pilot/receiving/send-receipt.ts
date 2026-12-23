import type { PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { completePendingReceipt, preparePendingReceipt, type PendingReceipt } from "./pending-receipt";
import { submitReceipt, type ContextState, type LookupCandidateView, type PilotScopeView, type ReceiptSubmission, type ReceiptView } from "./receiving-api";
import { sentWith } from "@/domains/pilot/receiving/delivery-review";
import { COST_ELSEWHERE, isWaiting, refusal } from "./delivery-list/save-run";
import { costElsewhere } from "./cost-retention";
import { releaseRow } from "./delivery-list/release-row";
import type { useDeliveryReview } from "./use-delivery-review";
import type { useReceivingCost } from "./use-receiving-cost";

export type ReceiptToSend = {
  scope: PilotScopeView; candidate: LookupCandidateView; submission: ReceiptSubmission;
  /** The same request, kept from an earlier try. */ pending: { submission: ReceiptSubmission } | null;
  /** The private record of a receipt with a cost, once it is prepared. */ privateRecord: PrivateCostRecord | null;
};
export type SendPorts = {
  cost: Pick<ReturnType<typeof useReceivingCost>, "draft" | "kept" | "prepare" | "complete" | "abandon">;
  delivery: Pick<ReturnType<typeof useDeliveryReview>, "prepare" | "acknowledge" | "changeRows" | "select" | "keptRows">;
  /** True once the server was asked to tie the cost to this receipt. Until then nothing can be in stock with it. */ bound: () => boolean;
  /** Called when this save froze the row itself, and with null just before anything is sent. */ froze: (operationKey: string | null) => void;
  /** Opens the row again if this window froze it and sent nothing. False when that couldn't be kept. */ unfreeze: () => boolean;
  /** Called for every yes from the ledger, also when this browser then fails to mark the row. */ sent: () => void; unkeep: () => void;
  start: () => void;
  /** False once the person, the venue or their access changed: this save then owns nothing any more. */ current: () => boolean;
  mayDispatch: (sent: ReceiptSubmission, prepared: PrivateCostRecord | null) => boolean;
  say: (message: string) => void; block: () => void; keep: (kept: PendingReceipt) => void;
  recorded: (receipt: ReceiptView) => void; access: (state: ContextState) => void; done: () => void;
};

/**
 * The server proved that this receipt is not in stock and can't be saved as it is. Its row opens again, so the person can
 * choose the wine again or correct the details. Anything less than proof keeps the exact request instead.
 */
async function reopen(scope: PilotScopeView, operationKey: string, no: NonNullable<ReturnType<typeof refusal>>, withCost: boolean, ports: SendPorts): Promise<void> {
  const { cost, delivery, say, block } = ports, none = `${no.message} Nothing was added to stock.`;
  if (withCost && !await cost.abandon()) { if (ports.current()) say(`${none} Its cost couldn’t be discarded, so the receipt can’t be changed yet: discard it below.`); return; }
  if (!ports.current()) return;
  const row = delivery.keptRows().find((item) => item.operationKey === operationKey);
  if (!row || !releaseRow(scope, delivery, row, ports.unkeep, no.rechoose) || !delivery.select(row.id)) {
    block(); say(`${none} This browser couldn’t open its row for changes again: reload this page.`); return;
  }
  say(withCost ? `${none} Its cost was discarded too, so add it again.` : none);
}

/** Sends one receipt from the entry form: freeze its row, keep a copy, send it, mark the row, clear the copy. */
export async function sendReceipt({ scope, candidate, submission, pending, privateRecord }: ReceiptToSend, ports: SendPorts): Promise<void> {
  const { cost, delivery, say, block } = ports;
  const before = delivery.keptRows().find((row) => row.operationKey === submission.operationKey), sentBefore = pending !== null || before !== undefined && isWaiting(before);
  const withCost = cost.draft !== null || privateRecord !== null, unkept = "The cost on this receipt isn’t kept and checked yet, so nothing was saved to stock.";
  ports.start();
  try {
    // The row is frozen for one cost record, so the server has to have that record first.
    const costId = privateRecord?.id ?? (withCost ? await cost.kept() : null);
    if (!ports.current()) return;
    if (withCost && !costId) { say(unkept); return; }
    const own = costId ? { id: costId, bound: privateRecord !== null } : undefined;
    if (before && isWaiting(before) && !sentWith(before, own)) { say(before.costRecordId ? COST_ELSEWHERE : "Another window is saving this receipt without a cost, so it wasn’t sent from here. Discard the cost here, then send the receipt again."); return; }
    if (!withCost && !sentBefore) {
      const waiting = await costElsewhere(scope, submission.operationKey); if (!ports.current()) return;
      if (waiting) { say(waiting); return; }
    }
    if (!delivery.prepare(submission, own)) { say("Check the numbers, the wine and any reason again before saving."); return; }
    if (before?.status === "review") ports.froze(submission.operationKey);
    let saved: { submission: ReceiptSubmission }, prepared = privateRecord;
    if (withCost) {
      try {
        prepared = await cost.prepare(submission);
        if (!ports.current()) return;
        if (!prepared.submission) throw new Error("cost_submission_missing");
        saved = { submission: { ...prepared.submission, costRecord: { id: prepared.id, revision: prepared.revision } } };
      } catch {
        if (!ports.current()) return;
        // Nothing went out and the cost is not tied to the receipt, so its row must not stay locked.
        if (!privateRecord && !ports.bound() && !ports.unfreeze()) block();
        say(privateRecord ? "The saved cost couldn’t be checked, so the receipt wasn’t sent this time. An earlier try may already be in stock: send it again before starting another."
          : unkept); return;
      }
    } else {
      const retained = preparePendingReceipt(scope, candidate, submission);
      if (!retained) {
        block();
        say(pending ? "This browser couldn’t check its copy of the receipt, so it wasn’t sent again. An earlier try may already be in stock."
          : "This browser couldn’t keep a copy of the receipt, so nothing was sent."); return;
      }
      saved = retained; ports.keep(retained);
    }
    // All async preparation is over. Recheck the current generation, exact
    // actor/partition/operation and private binding immediately before transport.
    if (!ports.current() || !ports.mayDispatch(saved.submission, prepared)) return;
    ports.froze(null);
    const outcome = await submitReceipt(scope, saved.submission);
    if (!ports.current()) return;
    const no = refusal(outcome, sentBefore);
    if (outcome.kind === "recorded") {
      ports.sent();
      if (!delivery.acknowledge(saved.submission, outcome.receipt)) {
        block(); say("The receipt is in stock, but this browser couldn’t mark its row as saved. Sending it again won’t add it twice."); return;
      }
      if (!(prepared ? cost.complete(prepared) : completePendingReceipt(scope, saved as PendingReceipt))) {
        block(); say("The receipt is in stock, but this browser couldn’t clear its own copy. Reload this page before starting another."); return;
      }
      ports.recorded(outcome.receipt);
    } else if (outcome.kind === "context") ports.access(outcome.state);
    else if (no) await reopen(scope, saved.submission.operationKey, no, prepared !== null, ports);
    else say(outcome.message);
  } finally { if (ports.current()) ports.done(); }
}

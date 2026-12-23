import type { PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { completePendingReceipt, preparePendingReceipt, type PendingReceipt } from "./pending-receipt";
import { submitReceipt, type ContextState, type LookupCandidateView, type PilotScopeView, type ReceiptSubmission, type ReceiptView } from "./receiving-api";
import type { useDeliveryReview } from "./use-delivery-review";
import type { useReceivingCost } from "./use-receiving-cost";

export type ReceiptToSend = {
  scope: PilotScopeView; candidate: LookupCandidateView; submission: ReceiptSubmission;
  /** The same request, kept from an earlier try. */ pending: { submission: ReceiptSubmission } | null;
  /** The private record of a receipt with a cost, once it is prepared. */ privateRecord: PrivateCostRecord | null;
};
export type SendPorts = {
  cost: Pick<ReturnType<typeof useReceivingCost>, "draft" | "prepare" | "complete">;
  delivery: Pick<ReturnType<typeof useDeliveryReview>, "prepare" | "acknowledge">;
  start: () => void;
  /** False once the person, the venue or their access changed: this save then owns nothing any more. */ current: () => boolean;
  mayDispatch: (sent: ReceiptSubmission, prepared: PrivateCostRecord | null) => boolean;
  say: (message: string) => void; block: () => void; keep: (kept: PendingReceipt) => void;
  recorded: (receipt: ReceiptView) => void; access: (state: ContextState) => void; done: () => void;
};

/** Sends one receipt from the entry form: freeze its row, keep a copy, send it, mark the row, clear the copy. */
export async function sendReceipt({ scope, candidate, submission, pending, privateRecord }: ReceiptToSend, ports: SendPorts): Promise<void> {
  const { cost, delivery, say, block } = ports;
  if (!delivery.prepare(submission)) { say("Check the numbers, the wine and any reason again before saving."); return; }
  ports.start();
  try {
    let saved: { submission: ReceiptSubmission }, prepared = privateRecord;
    if (cost.draft || privateRecord) {
      try {
        prepared = await cost.prepare(submission);
        if (!ports.current()) return;
        if (!prepared.submission) throw new Error("cost_submission_missing");
        saved = { submission: { ...prepared.submission, costRecord: { id: prepared.id, revision: prepared.revision } } };
      } catch {
        if (!ports.current()) return;
        say(privateRecord ? "The saved cost couldn’t be checked, so the receipt wasn’t sent this time. An earlier try may already be in stock: send it again before starting another."
          : "The cost on this receipt isn’t kept and checked yet, so nothing was saved to stock."); return;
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
    const outcome = await submitReceipt(scope, saved.submission);
    if (!ports.current()) return;
    if (outcome.kind === "recorded") {
      if (!delivery.acknowledge(saved.submission, outcome.receipt)) {
        block(); say("The receipt is in stock, but this browser couldn’t mark its row as saved. Sending it again won’t add it twice."); return;
      }
      if (!(prepared ? cost.complete(prepared) : completePendingReceipt(scope, saved as PendingReceipt))) {
        block(); say("The receipt is in stock, but this browser couldn’t clear its own copy. Reload this page before starting another."); return;
      }
      ports.recorded(outcome.receipt);
    } else if (outcome.kind === "context") ports.access(outcome.state);
    else say(outcome.message);
  } finally { if (ports.current()) ports.done(); }
}

import { NOTE } from "./receiving-notes";
import type { SubmitOutcome } from "./receiving-api";
import type { useDeliveryReview } from "./use-delivery-review";
import type { useReceivingCost } from "./use-receiving-cost";

export { CostCurrencyError } from "./cost-api";

type Cost = Pick<ReturnType<typeof useReceivingCost>, "abandon" | "discardExplained">;
type Delivery = Pick<ReturnType<typeof useDeliveryReview>, "release">;

/** After any discarded cost: opens its row to be confirmed again. Until that is kept, nothing can be sent. */
export function reopenAfterDiscard(operationKey: string, rows: Pick<ReturnType<typeof useDeliveryReview>, "resumeAccess" | "reopenAbandoned"> | undefined): { reopened: boolean; words: string } {
  // Access is verified by now, so rows hidden for that check can be shown and changed again.
  rows?.resumeAccess();
  const reopened = rows?.reopenAbandoned(operationKey) ?? false;
  return { reopened, words: reopened ? NOTE.costDiscarded : "The unsent cost was discarded, but this browser couldn’t open its row for changes again. Nothing can be sent until it can: try keeping the cost again, or reload this page." };
}

/**
 * After a receipt was refused for its currency: opens its row for changes again and returns what to say, or null when the
 * screen already says it. A cost that was already made ready can't be changed any more, so it is discarded, which opens the
 * row too; nothing is in stock under it (see currency-refusal).
 */
export async function reopenAfterCurrencyRefusal(message: string, operationKey: string, prepared: boolean, cost: Cost, delivery: Delivery): Promise<string | null> {
  if (!prepared) return delivery.release(operationKey) ? message : `${message} This browser couldn’t open its row for changes again: reload this page first.`;
  if (await cost.abandon()) return `${message} The old cost was discarded, so check the numbers of its row again and add the cost again.`;
  return cost.discardExplained() ? null : `${message} The old cost couldn’t be discarded yet. Try keeping the cost again, then discard it and add it in the right currency.`;
}

/** What to say after an answer that is not a receipt. Only a refused currency changes anything here. */
export async function wordsForUnsaved(outcome: Extract<SubmitOutcome, { kind: "error" | "conflict" }>, operationKey: string, prepared: boolean, cost: Cost, delivery: Delivery): Promise<string | null> {
  const refused = outcome.kind === "error" && outcome.refused === "currency";
  return refused && prepared ? reopenAfterCurrencyRefusal(outcome.message, operationKey, prepared, cost, delivery) : outcome.message;
}

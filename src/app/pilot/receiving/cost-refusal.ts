import type { SubmitOutcome } from "./receiving-api";
import type { useDeliveryReview } from "./use-delivery-review";
import type { useReceivingCost } from "./use-receiving-cost";

export { CostCurrencyError } from "./cost-api";

type Cost = Pick<ReturnType<typeof useReceivingCost>, "abandon">;
type Delivery = Pick<ReturnType<typeof useDeliveryReview>, "release">;

/**
 * After a receipt was refused for its currency: opens its row for changes again and returns what to say. A cost that was
 * already made ready can't be changed any more, so it is discarded; nothing is in stock under it (see currency-refusal).
 */
export async function reopenAfterCurrencyRefusal(message: string, operationKey: string, prepared: boolean, cost: Cost, delivery: Delivery): Promise<string> {
  if (prepared && !await cost.abandon()) return `${message} The old cost couldn’t be discarded yet. Try keeping the cost again, then discard it and add it in the right currency.`;
  const words = prepared ? `${message} The old cost was discarded, so add it again.` : message;
  return delivery.release(operationKey) ? words : `${words} This browser couldn’t open its row for changes again: reload this page first.`;
}

/** What to say after an answer that is not a receipt. Only a refused currency changes anything here. */
export async function wordsForUnsaved(outcome: Extract<SubmitOutcome, { kind: "error" | "conflict" }>, operationKey: string, prepared: boolean, cost: Cost, delivery: Delivery): Promise<string> {
  const refused = outcome.kind === "error" && outcome.refused === "currency";
  return refused && prepared ? reopenAfterCurrencyRefusal(outcome.message, operationKey, prepared, cost, delivery) : outcome.message;
}

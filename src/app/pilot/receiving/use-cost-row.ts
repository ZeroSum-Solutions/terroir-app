import { useCallback, useRef, type RefObject } from "react";
import type { ReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import type { useDeliveryReview } from "./use-delivery-review";

type Actions = RefObject<{ delivery: Pick<ReturnType<typeof useDeliveryReview>, "adoptReview" | "release" | "changedElsewhere" | "isReady"> } | null>;
const NO_ROW = "A cost you were entering is back, but its wine has no open row in this delivery list. Discard the cost to go on with the list.";
const DISCARDED = "The unsent cost was discarded, but this browser couldn’t open its row for changes again.";

/**
 * Keeps a cost and the row of its receipt in step. A frozen row opens again only when the server gave up the very
 * cost it was frozen for: another window may be sending it, and a row that opens too early can put one delivery into stock twice.
 */
export function useCostRow(actions: Actions, say: (message: string) => void, block: (blocked: true) => void) {
  const adopting = useRef<{ receipt: ReceivingDraft; costRecordId: string } | null>(null), given = useRef<string | null>(null);

  /** What waited until the list was on the screen: a row to open again, and a receipt that needs a row to be checked in. */
  const catchUp = useCallback(() => {
    const now = actions.current; if (!now) return;
    if (given.current && now.delivery.isReady()) {
      if (now.delivery.release(given.current)) given.current = null;
      else if (!now.delivery.changedElsewhere()) { given.current = null; block(true); say(DISCARDED); }
    }
    const waiting = adopting.current; if (!waiting) return;
    const result = now.delivery.adoptReview(waiting.receipt, waiting.costRecordId); if (result === "later") return;
    adopting.current = null;
    if (result === "refused") say(NO_ROW);
  }, [actions, say, block]);

  const restart = useCallback(() => { adopting.current = null; given.current = null; }, []);
  const recovered = (receipt: ReceivingDraft, costRecordId: string) => { adopting.current = { receipt, costRecordId }; catchUp(); };
  const abandoned = (costRecordId: string) => { given.current = costRecordId; catchUp(); };
  return { catchUp, restart, recovered, abandoned };
}

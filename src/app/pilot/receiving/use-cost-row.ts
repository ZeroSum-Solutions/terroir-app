import { useCallback, useRef, type RefObject } from "react";
import type { ReleaseProof } from "@/domains/pilot/receiving/delivery-review";
import type { ReceivingDraft } from "@/domains/pilot/receiving/review-draft";
import type { useDeliveryReview } from "./use-delivery-review";
import type { useReceivingCost } from "./use-receiving-cost";

type Actions = RefObject<{ cost: Pick<ReturnType<typeof useReceivingCost>, "isBound">; delivery: Pick<ReturnType<typeof useDeliveryReview>, "adoptReview" | "release" | "changedElsewhere" | "isReady"> } | null>;
const NO_ROW = "A cost you were entering is back, but its wine has no open row in this delivery list. Discard the cost to go on with the list.";
const DISCARDED = "The unsent cost was discarded, but this browser couldn’t open its row for changes again.";

/**
 * Keeps a cost and the row of its receipt in step. A frozen row opens again only with a `ReleaseProof`: another window may be
 * sending it, and a row that opens too early can put one delivery into stock twice.
 */
export function useCostRow(actions: Actions, say: (message: string) => void, block: (blocked: true) => void) {
  const frozen = useRef<string | null>(null), adopting = useRef<{ receipt: ReceivingDraft; costRecordId: string } | null>(null), proof = useRef<ReleaseProof | null>(null);

  /** What waited until the list was on the screen: a row to open again, and a receipt that needs a row to be checked in. */
  const catchUp = useCallback(() => {
    const now = actions.current; if (!now) return;
    if (proof.current && now.delivery.isReady()) {
      if (now.delivery.release(proof.current)) proof.current = null;
      else if (!now.delivery.changedElsewhere()) { proof.current = null; block(true); say(DISCARDED); }
    }
    const waiting = adopting.current; if (!waiting) return;
    const result = now.delivery.adoptReview(waiting.receipt, waiting.costRecordId); if (result === "later") return;
    adopting.current = null;
    if (result === "refused") say(NO_ROW);
  }, [actions, say, block]);

  const restart = useCallback(() => { frozen.current = null; adopting.current = null; proof.current = null; }, []);
  const recovered = (receipt: ReceivingDraft, costRecordId: string) => { adopting.current = { receipt, costRecordId }; catchUp(); };
  const abandoned = (costRecordId: string, preparedFor: string | null) => { proof.current = { kind: "abandoned", costRecordId, preparedFor }; catchUp(); };
  const froze = (operationKey: string | null) => { frozen.current = operationKey; };
  /** True when there was nothing to open, or the row is open again. */
  const unfreeze = () => {
    const operationKey = frozen.current, now = actions.current;
    if (!operationKey || !now || now.cost.isBound()) return true;
    if (!now.delivery.release({ kind: "unsent", operationKey })) return false;
    frozen.current = null; return true;
  };
  const unfreezeOr = (message: string) => { const opened = unfreeze(); if (!opened && !actions.current?.delivery.changedElsewhere()) { block(true); say(message); } return opened; };
  return { catchUp, restart, recovered, abandoned, froze, unfreeze, unfreezeOr };
}

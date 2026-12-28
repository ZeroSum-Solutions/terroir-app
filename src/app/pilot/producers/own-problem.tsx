import type { ComponentProps } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { RISK_NOTICE } from "../people/form-parts";
import type { Refused } from "./producers-api";
import { inDoubt } from "./use-answer-for";
import { WayOn } from "./way-on";

/** For an address that names no page. */
export const MISSING: Refused = { ok: false, code: "PRODUCER_NOT_FOUND", words: PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message };

type Props = { refused: Refused; onRetry?: () => void; /** Where to go when nothing else fits. */ back?: ComponentProps<typeof WayOn>["back"] };

/** Why a page of this lane can't be shown, and the way on from there. */
export function OwnProblem({ refused, onRetry, back }: Props) {
  if (refused.code === "not_ready") return <p className="text-control text-ink-soft">{refused.words}</p>;
  return (
    <div className="grid justify-items-start gap-md">
      <p role="alert" className={RISK_NOTICE}>{refused.words}</p>
      {refused.code === "unknown" || inDoubt(refused.code) ? <PressButton onClick={onRetry}>Try again</PressButton> : <WayOn code={refused.code} back={back} />}
    </div>
  );
}

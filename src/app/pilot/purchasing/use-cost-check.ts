import { useState } from "react";
import type { MarginRow } from "@/domains/pilot/pricing/contract";
import { accessLost, readMargins } from "../list/list-api";
import { EVERY_MS, useReading } from "../list/use-reading";
import { useAnswerGuard, type Sent } from "../setup/setup-api";
import type { PurchasingFigures } from "./purchasing-api";

/** Whether the costs in the answer on screen may be shown right now. */
export type CostView = "shown" | "checking" | "hidden";
export type CostCheck = { costs: CostView; /** The open wine's margins, once read. */ sent: Sent<MarginRow[]> | null; again: () => void };

/**
 * Asks whether this person may still see cost, by reading margins: at once when a wine with a cost opens, and every
 * minute while any cost is on screen, open or not. No cost shows from the opening until the answer, nor after a check
 * that failed. A refusal counts even when something newer was asked since. It lives as long as the one answer the
 * list shows, and that answer came with its costs, so nothing is asked before a wine opens or a minute has passed.
 */
export function useCostCheck(data: PurchasingFigures, open: string | null, onCostRefused: () => void, onAccessLost: () => void): CostCheck {
  const priced = data.rows.filter((row) => row.cost).map((row) => row.packageId);
  const wine = open !== null && priced.includes(open) ? open : null, about = wine ?? priced[0];
  const [answer, setAnswer] = useState<{ wine: string; sent: Sent<MarginRow[]> } | null>(null);
  const answerGuard = useAnswerGuard();
  const { loading, failed, again } = useReading(async (newest) => {
    const current = answerGuard();
    const sent = await readMargins({ accountId: data.actorUserId, businessId: data.scope.tenantId, venueId: data.scope.venueId }, [about]);
    if (!current()) return "stop";
    if (!sent.ok && accessLost(sent)) {
      if (sent.status === 403 && sent.code === "LIST_COST_DENIED") onCostRefused(); else onAccessLost();
      return "stop";
    }
    if (newest()) setAnswer({ wine: about, sent });
    return sent.ok ? EVERY_MS : "failed";
  }, { on: about !== undefined, given: wine === null });
  return { costs: loading ? "checking" : failed ? "hidden" : "shown", sent: !loading && answer?.wine === wine ? answer.sent : null, again };
}

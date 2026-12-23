import { useCallback, useEffect, useRef, useState } from "react";
import type { MarginRow } from "@/domains/pilot/pricing/contract";
import { accessLost, readMargins } from "../list/list-api";
import { useMinuteRead } from "../list/use-minute-read";
import type { Sent } from "../setup/setup-api";
import type { PurchasingFigures } from "./purchasing-api";

/** Whether the costs in the answer on screen may be shown right now. */
export type CostView = "shown" | "checking" | "hidden";
export type CostCheck = { costs: CostView; /** The open wine's margins, once read. */ sent: Sent<MarginRow[]> | null; again: () => void };
type Run = { asked: object; wine: string | null; n: number; started: boolean };

/**
 * Opening a wine that came with a cost asks the server for its margins, which also asks whether this person may still
 * see cost. The screen owns that question, not the opened wine: no cost shows anywhere until it is answered or after
 * it failed, and a refusal counts even when the wine was closed meanwhile. While the wine is open it asks again every
 * minute, because its price may have changed. `asked` is the question the figures answer.
 */
export function useCostCheck(asked: object, data: PurchasingFigures | null, open: string | null, onCostRefused: () => void, onAccessLost: () => void): CostCheck {
  const wine = data?.rows.some((row) => row.packageId === open && row.cost) ? open : null;
  const [run, setRun] = useState<Run>({ asked, wine: null, n: 0, started: false });
  const [result, setResult] = useState<{ n: number; sent: Sent<MarginRow[]> } | null>(null);
  // Set while rendering, so a wine never opens with the costs of before its check.
  if (run.asked !== asked || run.wine !== wine) {
    setRun({ asked, wine, n: wine === null ? run.n : run.n + 1, started: wine !== null || (run.asked === asked && run.started) });
  }
  const current = useRef(asked);
  useEffect(() => { current.current = asked; }, [asked]);
  const accountId = data?.actorUserId, businessId = data?.scope.tenantId, venueId = data?.scope.venueId;
  const ask = useCallback(() => run.wine !== null && accountId && businessId && venueId
    ? readMargins({ accountId, businessId, venueId }, [run.wine]) : Promise.resolve(null), [run, accountId, businessId, venueId]);
  const take = useCallback((sent: Sent<MarginRow[]> | null) => {
    if (sent === null || current.current !== run.asked) return;
    if (!sent.ok && accessLost(sent)) return sent.status === 403 && sent.code === "LIST_COST_DENIED" ? onCostRefused() : onAccessLost();
    setResult((now) => now && now.n > run.n ? now : { n: run.n, sent });
  }, [run, onCostRefused, onAccessLost]);
  useEffect(() => { void ask().then(take); }, [ask, take]);
  const answer = result?.n === run.n ? result.sent : null;
  useMinuteRead(run.wine !== null && answer !== null, () => ask().then(take));
  return {
    costs: !run.started ? "shown" : answer === null ? "checking" : answer.ok ? "shown" : "hidden",
    sent: run.wine === null ? null : answer,
    again: useCallback(() => setRun((now) => ({ ...now, n: now.n + 1 })), []),
  };
}

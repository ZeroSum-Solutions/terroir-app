"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { MarginRow } from "@/domains/pilot/pricing/contract";
import { COST_TAX_WORDS, MARGIN_UNAVAILABLE_WORDS, marginLine } from "@/domains/pilot/pricing/margin";
import { inServingOrder, NO_PRICE, servingWords } from "@/domains/pilot/pricing/words";
import { moneyWords, timeInSentence } from "./purchasing-words";
import type { CostCheck } from "./use-cost-check";

/** Shown only for a wine that came with its cost. Each margin stands beside the one price it was worked out on. */
export function PurchasingMargins({ packageId, check: { sent, again } }: { packageId: string; check: CostCheck }) {
  if (!sent) return <p role="status" className="text-control text-ink-soft">Working out the margin…</p>;
  if (!sent.ok) return <div className="flex flex-wrap items-center gap-sm text-control text-ink">
    <p role="alert">The margin couldn’t be shown. {sent.message}</p><PressButton size="sm" onClick={again}>Read the margin again</PressButton>
  </div>;
  const rows = inServingOrder(sent.data.filter((item) => item.packageId === packageId));
  return <div className="space-y-xs">
    <h4 className="text-body-sm text-ink-soft">Margin on the list price</h4>
    {rows.length === 0 ? <p className="text-control text-ink">{NO_PRICE}</p>
      : <ul className="grid gap-xs">{rows.map((item) => <li key={item.priceId} className="break-words text-control tabular-nums text-ink">{marginWords(item)}</li>)}</ul>}
    {rows.some((item) => item.margin.state === "known") ? <p className="text-body-sm text-ink-soft">{COST_TAX_WORDS}</p> : null}
  </div>;
}

function marginWords({ margin, cost, ...item }: MarginRow): string {
  const price = `${servingWords(item)} ${moneyWords(item.priceMinor, item.currency)}, since ${timeInSentence(item.priceFrom)}.`;
  if (margin.state === "unavailable") return `${price} ${MARGIN_UNAVAILABLE_WORDS[margin.reason]}.`;
  const basis = cost ? ` The wine costs ${margin.costPercent} of the price, at ${moneyWords(cost.amountMinor, cost.currency)} per package.` : "";
  return `${price} Margin ${marginLine(margin, item.currency)}.${basis}`;
}

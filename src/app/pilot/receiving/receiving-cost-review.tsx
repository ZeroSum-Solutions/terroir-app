"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { COST_CURRENCY_EXPONENTS, formatReceiptCost, parseReceiptCost, costCurrencySchema } from "@/domains/pilot/receiving/cost";
import type { useReceivingCost } from "./use-receiving-cost";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";
import { INPUT } from "./receiving-styles";

/** The way out of a private review the server has not kept. The page cannot be left without it, so it never depends on a chosen wine. */
export function CostRetentionRetry({ cost }: { cost: ReturnType<typeof useReceivingCost> }) {
  if (!cost.blocked || !cost.draft) return null;
  return <PressButton className="mt-sm" disabled={cost.outstanding > 0 || cost.phase !== "idle"} onClick={() => void cost.retryRetention()}>{cost.record?.state === "abandoned" ? "Finish discarding" : "Try keeping the cost again"}</PressButton>;
}

export function ReceivingCostReview({ cost, disabled, canDiscard = false }: { cost: ReturnType<typeof useReceivingCost>; disabled: boolean; canDiscard?: boolean }) {
  if (!cost.allowed || cost.checking) return null;
  if (cost.record?.state === "abandoned") return <CostRetentionRetry cost={cost} />;
  if (!cost.draft) return <PressButton disabled={disabled || cost.blocked} onClick={() => void cost.enable()}>Add optional cost per package</PressButton>;
  let summary = "No cost entered.";
  let valid = true;
  try { const value = parseReceiptCost(cost.draft.costAmount, cost.draft.costCurrency); if (value) summary = formatReceiptCost(value); }
  catch { valid = false; summary = "Enter an amount of zero or more, with no more decimals than the currency uses."; }
  const locked = disabled || cost.blocked || cost.record?.state !== "draft";
  return <div>{cost.retentionUncertain ? <p role="status" className="mb-sm text-body-sm text-risk-ink">The latest cost isn’t kept yet. Keep this page open.</p> : null}<fieldset className="space-y-md rounded-card border border-rule p-md" disabled={locked}>
    <legend className="px-xs text-control font-medium">Cost per package</legend>
    <p className="text-body-sm text-grey">Optional. Enter the price of one bottle, not of a case or the whole delivery. Costs are kept private on the server.</p>
    <label className="block text-control font-medium" htmlFor="receiving-cost-amount">Cost per package
      <input className={INPUT} id="receiving-cost-amount" type="text" inputMode="decimal" maxLength={24} value={cost.draft.costAmount} onChange={event => cost.setAmount(event.target.value)} />
    </label>
    <label className="block text-control font-medium" htmlFor="receiving-cost-currency">Currency
      <SelectField className={INPUT} id="receiving-cost-currency" value={cost.draft.costCurrency} onChange={event => cost.setCurrency(costCurrencySchema.parse(event.target.value))}>
        {Object.keys(COST_CURRENCY_EXPONENTS).map(currency => <option key={currency} value={currency}>{currency}</option>)}
      </SelectField>
    </label>
    <p className="text-body-sm text-grey" role="status">{summary}</p>
    <label className="flex min-h-11 items-center gap-sm text-control"><input type="checkbox" className="focus-ring h-5 w-5" disabled={locked || !valid} checked={cost.draft.costConfirmed} onChange={event => cost.setConfirmed(event.target.checked)} />The cost and currency are right.</label>
  </fieldset>{cost.record?.state === "draft" ? <PressButton className="mt-sm" disabled={!canDiscard || cost.blocked || cost.outstanding > 0 || cost.phase !== "idle"} onClick={() => void cost.abandon()}>Discard this cost</PressButton> : null}{cost.record?.state === "prepared" ? <div className="mt-sm"><p className="text-body-sm text-grey">This receipt isn’t confirmed as in stock yet. Send it again first. If it can’t be sent any more, discard it: a receipt that is already in stock won’t be discarded. You then check the numbers again and can add a cost again; without one, the receipt is saved without a cost.</p><PressButton className="mt-xs" disabled={!canDiscard || cost.blocked || cost.outstanding > 0 || cost.phase !== "idle"} onClick={() => void cost.abandon()}>Discard if not in stock</PressButton></div> : null}<CostRetentionRetry cost={cost} /></div>;
}

/** Cost acknowledgement remains in authorized memory only; ordinary receipt/history DTOs stay cost-free. */
export function ReceivingCostAcknowledgement({ canonical }: { canonical: string }) {
  let summary: string;
  try {
    const submission = receiptSubmissionSchema.parse(JSON.parse(canonical));
    if (submission.cost === undefined) return null;
    summary = submission.cost === null ? "No cost entered." : formatReceiptCost(submission.cost);
  } catch { return null; }
  return <p className="mt-xs text-body-sm text-grey">Cost per package: {summary}</p>;
}

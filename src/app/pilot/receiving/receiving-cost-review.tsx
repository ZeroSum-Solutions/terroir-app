"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { COST_CURRENCY_EXPONENTS, formatReceiptCost, parseReceiptCost, costCurrencySchema } from "@/domains/pilot/receiving/cost";
import type { useReceivingCost } from "./use-receiving-cost";
import { isForOtherReceipt } from "./cost-retention";
import { wineWords } from "./delivery-list/list-words";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";
import { INPUT } from "./receiving-styles";

type Cost = ReturnType<typeof useReceivingCost>;
const priceOf = (draft: { costAmount: string; costCurrency: string }) => draft.costAmount.trim() ? `${draft.costCurrency} ${draft.costAmount.trim()} per package` : "no cost";

/** Two windows saved different costs. Both prices are shown; the one that stays has to be ticked again before it is saved. */
function CostKeptElsewhere({ cost, disabled }: { cost: Cost; disabled: boolean }) {
  if (!cost.conflict || !cost.draft) return null;
  const other = cost.conflict.draft;
  if (isForOtherReceipt(cost.conflict, cost.draft) && other.attempt) return <section aria-label="Cost of another receipt" className="mt-md rounded-card border border-rule-strong p-md">
    <p role="alert" className="break-words text-control">{priceOf(other)} is open for another receipt: {wineWords(other.attempt.candidate)}{other.sourceRef.trim() ? `, ${other.sourceRef.trim()}` : ""}. Finish that receipt first, or discard one of the two costs.</p>
    <PressButton className="mt-sm" disabled={disabled} onClick={() => void cost.discardOther()}>Discard the other cost</PressButton>
  </section>;
  return <section aria-label="Cost saved in another window" className="mt-md rounded-card border border-rule-strong p-md">
    <p role="alert" className="break-words text-control">Another window saved {priceOf(other)}. Here it is {priceOf(cost.draft)}. Which one is right for this receipt?</p>
    <div className="mt-sm flex flex-wrap gap-sm">
      <PressButton disabled={disabled} onClick={() => cost.resolveConflict("theirs")}>Use {priceOf(other)}</PressButton>
      <PressButton disabled={disabled} onClick={() => cost.resolveConflict("mine")}>Keep {priceOf(cost.draft)}</PressButton>
    </div>
  </section>;
}

/** The way out of a private review the server has not kept. The page cannot be left without it, so it never depends on a chosen wine. */
export function CostRetentionRetry({ cost }: { cost: ReturnType<typeof useReceivingCost> }) {
  if (!cost.blocked || !cost.draft || cost.conflict) return null;
  return <PressButton className="mt-sm" disabled={cost.outstanding > 0 || cost.phase !== "idle"} onClick={() => void cost.retryRetention()}>Try keeping the cost again</PressButton>;
}

/** What is left to do about an open cost that isn't tied to a receipt yet: choose, keep or drop it. It never depends on a chosen wine. */
export function OpenCost({ cost, canDiscard, alone = false }: { cost: Cost; canDiscard: boolean; /** No price field is on the screen, so the price is said here. */ alone?: boolean }) {
  if (!cost.draft) return null;
  const still = cost.outstanding > 0 || cost.phase !== "idle", unsent = cost.record === null || cost.record.state === "draft", wine = cost.draft.attempt?.candidate;
  return <div>
    {alone && unsent ? <p className="break-words text-control">{cost.stray ? `A cost is still open: ${priceOf(cost.draft)}${wine ? ` for ${wineWords(wine)}` : ""}. ${cost.stray === "saved" ? "That receipt is already finished, so the cost can’t be added to it here" : "The list on the screen has another receipt now, so the cost isn’t used for it"}. Discard this cost to go on.`
      : `A cost is open here: ${priceOf(cost.draft)}. Find its wine to go on, or discard it.`}</p> : null}
    {cost.unsaved ? <p role="status" className="mt-sm text-body-sm text-ink-soft">This cost is only on this page until you tick that it is right.</p> : null}
    <CostKeptElsewhere cost={cost} disabled={still} />
    <div className="flex flex-wrap gap-sm"><CostRetentionRetry cost={cost} />
      {unsent ? <PressButton className="mt-sm" disabled={!canDiscard || still} onClick={() => void cost.abandon()}>Discard this cost</PressButton> : null}</div>
  </div>;
}

export function ReceivingCostReview({ cost, disabled, canDiscard = false, canDrop = canDiscard }: { cost: Cost; disabled: boolean; /** A prepared receipt with a cost may be given up. */ canDiscard?: boolean; /** A cost that was never sent may be dropped, also while it isn't kept. */ canDrop?: boolean }) {
  if (!cost.allowed || cost.checking) return null;
  if (!cost.draft) return <PressButton disabled={disabled || cost.blocked} onClick={() => void cost.enable()}>Add optional cost per package</PressButton>;
  let summary = "No cost entered.";
  let valid = true;
  try { const value = parseReceiptCost(cost.draft.costAmount, cost.draft.costCurrency); if (value) summary = formatReceiptCost(value); }
  catch { valid = false; summary = "Enter an amount of zero or more, with no more decimals than the currency uses."; }
  const locked = disabled || cost.blocked || cost.record !== null && cost.record.state !== "draft";
  return <div>{cost.retentionUncertain && !cost.conflict ? <p role="status" className="mb-sm text-body-sm text-risk-ink">The latest cost isn’t kept yet. Keep this page open.</p> : null}<fieldset className="space-y-md rounded-card border border-rule p-md" disabled={locked}>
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
  </fieldset>{cost.record?.state === "prepared" ? <div className="mt-sm"><p className="text-body-sm text-grey">This receipt isn’t confirmed as in stock yet. Send it again first. If it can’t be sent any more, discard it: a receipt that is already in stock won’t be discarded. You then check the numbers again and can add a cost again; without one, the receipt is saved without a cost.</p><PressButton className="mt-xs" disabled={!canDiscard || cost.outstanding > 0 || cost.phase !== "idle"} onClick={() => void cost.abandon()}>Discard if not in stock</PressButton></div> : null}<OpenCost cost={cost} canDiscard={canDrop} /></div>;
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

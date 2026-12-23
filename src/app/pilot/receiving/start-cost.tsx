"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { costCurrencySchema, type CostCurrency } from "@/domains/pilot/receiving/cost";
import { readSettings } from "../setup/venue-settings/settings-api";
import { CURRENCY_NAMES } from "../setup/venue-settings/settings-words";
import { INPUT } from "./receiving-styles";
import type { useReceivingCost } from "./use-receiving-cost";

/** Starts a cost in the venue's own currency. A venue without one is asked for this cost's currency; none is ever assumed. */
export function StartCost({ cost, disabled }: { cost: ReturnType<typeof useReceivingCost>; disabled: boolean }) {
  const [step, setStep] = useState<"idle" | "reading" | "asking" | "failed">("idle");
  const [choice, setChoice] = useState<CostCurrency | null>(null);
  const latest = useRef({ cost, disabled }), reading = useRef<AbortController | null>(null);
  // A receipt on its way, or saved since, takes no cost from an answer that comes later.
  useLayoutEffect(() => { latest.current = { cost, disabled }; if (disabled) reading.current?.abort(); });
  useEffect(() => () => reading.current?.abort(), []);

  async function start() {
    const scope = cost.scope;
    if (!scope?.actorUserId) return;
    reading.current?.abort();
    const control = reading.current = new AbortController();
    setStep("reading");
    const sent = await readSettings(scope, scope.actorUserId, control.signal);
    if (reading.current !== control) return;
    const now = latest.current;
    if (control.signal.aborted || now.disabled || JSON.stringify(now.cost.scope) !== JSON.stringify(scope)) { setStep("idle"); return; }
    if (!sent.ok) { setStep("failed"); return; }
    if (sent.data.currency === null) { setChoice(null); setStep("asking"); return; }
    setStep("idle"); void now.cost.enable(sent.data.currency);
  }

  if (step === "asking") return <fieldset className="space-y-md rounded-card border border-rule p-md" disabled={disabled}>
    <legend className="px-xs text-control font-medium">Cost per package</legend>
    <p className="text-body-sm text-grey" role="status">This venue has no currency yet, so choose the one this cost is in. An owner can set the venue’s currency in its settings.</p>
    <label className="block text-control font-medium" htmlFor="receiving-start-currency">Currency
      <SelectField className={INPUT} id="receiving-start-currency" value={choice ?? ""} onChange={(event) => setChoice(costCurrencySchema.safeParse(event.target.value).data ?? null)}>
        <option value="">Choose a currency</option>
        {costCurrencySchema.options.map((code) => <option key={code} value={code}>{CURRENCY_NAMES[code]}</option>)}
      </SelectField>
    </label>
    <div className="flex flex-wrap gap-sm">
      <PressButton disabled={disabled || cost.blocked || choice === null} onClick={() => { if (choice) void cost.enable(choice); }}>Add the cost</PressButton>
      <PressButton disabled={disabled} onClick={() => setStep("idle")}>No cost</PressButton>
    </div>
  </fieldset>;
  return <div>
    <PressButton disabled={disabled || cost.blocked || step === "reading"} busy={step === "reading"} onClick={() => void start()}>Add optional cost per package</PressButton>
    {step === "failed" ? <p role="alert" className="mt-xs text-body-sm text-risk-ink">We couldn’t check which currency this venue uses, so no cost was added. Try again, or save the receipt without a cost.</p> : null}
  </div>;
}

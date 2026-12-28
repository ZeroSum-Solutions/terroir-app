"use client";

import { useId, type ReactNode } from "react";

import { SelectField } from "@/components/terroir-ui/select-field";
import type { CostCurrency } from "@/domains/pilot/receiving/cost";

import { INPUT } from "../setup/setup-api";
import { CURRENCIES, readAmount } from "./listing-check";
import { RISK_NOTICE } from "./market-parts";
import { priceWords } from "./market-words";

const NAMES = new Intl.DisplayNames("en", { type: "currency" });
export type PriceTyped = { amount: string; currency: CostCurrency | "" };

/** An amount and its currency. `fixed` leaves no choice of currency. */
export function PriceFields({ legend, hint, reads, fixed, typed, problems, disabled, onType }: {
  legend: string; hint: string; /** Begins the line that reads the price back, such as "You ask". */ reads: string; fixed?: CostCurrency;
  typed: PriceTyped; problems: Partial<Record<keyof PriceTyped, string>>; disabled: boolean; onType: (typed: PriceTyped) => void;
}) {
  const id = useId();
  const currency = fixed ?? typed.currency;
  const field = (name: keyof PriceTyped, says?: string) => ({
    id: `${id}-${name}`, name, disabled, value: typed[name], "aria-invalid": problems[name] ? true : undefined,
    "aria-describedby": [says, problems[name] ? `${id}-${name}-problem` : null].filter(Boolean).join(" ") || undefined,
    onChange: ({ target }: { target: { value: string } }) => onType({ ...typed, [name]: target.value }),
  });
  const wrong = (name: keyof PriceTyped) => (problems[name] ? <p id={`${id}-${name}-problem`} className={`mt-xs ${RISK_NOTICE}`}>{problems[name]}</p> : null);
  // Reads a price back while it is typed, so a slip shows before anybody else sees it.
  const read = currency === "" || typed.amount.trim() === "" ? null : readAmount(typed.amount, currency);
  return (
    <fieldset className="min-w-0">
      <legend className="font-serif text-subheading font-bold">{legend}</legend>
      <p id={`${id}-hint`} className="text-control text-ink-soft">{hint}</p>
      <div className="mt-sm grid gap-sm sm:grid-cols-2">
        <Labelled htmlFor={`${id}-amount`} label="Amount"><input {...field("amount", `${id}-hint`)} type="text" inputMode="decimal" autoComplete="off" maxLength={24} className={`${INPUT} tabular-nums`} /></Labelled>
        {fixed ? <div className="min-w-0"><p className="text-control">Currency</p><p className="mt-xs flex min-h-11 items-center text-body-lg">{fixed}, {NAMES.of(fixed)}</p></div> : (
          <Labelled htmlFor={`${id}-currency`} label="Currency">
            <SelectField {...field("currency")} className={INPUT}>
              <option value="">Choose</option>
              {CURRENCIES.map((code) => <option key={code} value={code}>{`${code}, ${NAMES.of(code)}`}</option>)}
            </SelectField>
          </Labelled>
        )}
      </div>
      {wrong("amount")}
      {wrong("currency")}
      <p role="status" className="mt-xs text-control empty:hidden">{read && "price" in read ? `${reads} ${priceWords(read.price)}.` : null}</p>
    </fieldset>
  );
}

const Labelled = ({ htmlFor, label, children }: { htmlFor: string; label: string; children: ReactNode }) => <div className="min-w-0"><label htmlFor={htmlFor} className="text-control">{label}</label>{children}</div>;

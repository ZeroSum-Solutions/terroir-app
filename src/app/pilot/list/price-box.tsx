"use client";

import { useId, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { TaxBasis } from "@/domains/pilot/pricing/contract";
import { priceWithTax, servingWords, venueTime } from "@/domains/pilot/pricing/words";
import { INPUT } from "../setup/setup-api";
import { pourProblem, type PriceField, type PricedWine } from "./price-form";

const MOVED_WORDS = { no: "", saved: "Changed by someone else. ", started: "A planned price has started. " } as const;

/** One price with its own tax setting: changing it here changes no other price. */
export function PriceBox({ field, problem, old, timeZone, onChange }: { field: PriceField; /** True when the prices could not be read again. */ old: boolean; problem?: string; timeZone: string | null; onChange: (change: Partial<PriceField>) => void }) {
  const note = useId(), tax = useId(), label = servingWords(field, field.packageKind);
  return (
    <div>
      <div className="grid gap-sm sm:grid-cols-2">
        <label className="block text-control">{label}
          <input className={INPUT} inputMode="decimal" autoComplete="off" maxLength={24} value={field.typed} aria-invalid={problem ? true : undefined} aria-describedby={note} onChange={(event) => onChange({ typed: event.target.value })} />
        </label>
        <label className="block text-control" htmlFor={tax}>Tax<span className="sr-only"> on {label}</span>
          <SelectField id={tax} className={INPUT} value={field.taxBasis} aria-describedby={note} onChange={(event) => onChange({ taxBasis: event.target.value as TaxBasis | "" })}>
            <option value="">Choose</option><option value="includes_tax">Tax is included</option><option value="before_tax">Tax is added later</option>
          </SelectField>
        </label>
      </div>
      <p id={note} className={`mt-xs text-caption ${field.moved !== "no" || problem ? "text-risk-ink" : "text-ink-soft"}`}>
        {problem ? `${problem} ` : ""}{MOVED_WORDS[field.moved]}{old ? "When last read" : "Now"}: {priceWithTax(field.current)}{field.offered ? ". The box holds the old wine's price" : ""}
      </p>
      {field.next ? (
        <label className="mt-xs flex min-h-11 items-center gap-sm text-control">
          <input type="checkbox" className="size-5 focus-ring" checked={field.cancelPlanned} onChange={(event) => onChange({ cancelPlanned: event.target.checked })} />
          Cancel the planned change: {priceWithTax(field.next)} from {venueTime(field.next.from, timeZone)}
        </label>
      ) : null}
    </div>
  );
}

export function GlassSize({ wine, fields, onAdd }: { wine: PricedWine; fields: PriceField[]; onAdd: (pourMl: number) => void }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  function add() {
    const size = pourProblem(text, wine, fields);
    if ("problem" in size) return setProblem(size.problem);
    onAdd(size.pourMl);
    setText("");
    setProblem(null);
  }
  return (
    <div>
      <div className="flex items-end gap-sm">
        <label className="block min-w-0 grow text-control">Another glass size, in ml<input className={INPUT} inputMode="numeric" maxLength={8} value={text} onChange={(event) => setText(event.target.value)} /></label>
        <PressButton size="lg" disabled={text.trim() === ""} onClick={add}>Add</PressButton>
      </div>
      {problem ? <p role="alert" className="mt-xs text-caption text-risk-ink">{problem}</p> : null}
    </div>
  );
}

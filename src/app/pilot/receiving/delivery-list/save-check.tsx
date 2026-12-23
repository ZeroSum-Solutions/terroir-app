"use client";
import { useEffect, useRef } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { venueTimeInSentence } from "../../today/venue-time";
import type { RepeatWarning } from "./repeat-invoice";
import { countWords, rowsWord, wineWords, winesWord } from "./list-words";

function warningWords(row: DeliveryRow, warning: RepeatWarning): string {
  const under = new Map<string, string[]>();
  for (const { sourceRef, packageCount, receivedAt } of warning.earlier) {
    const when = venueTimeInSentence(receivedAt);
    under.set(sourceRef, [...under.get(sourceRef) ?? [], `${countWords(row, packageCount)}${when ? ` (${when})` : ""}`]);
  }
  return [...[...under].map(([sourceRef, past]) => `Already received under ${sourceRef}: ${past.join(", ")}.`),
    warning.alsoRows.length ? `${rowsWord(warning.alsoRows)} of this list ${warning.alsoRows.length === 1 ? "has" : "have"} the same wine and invoice number.` : ""].filter(Boolean).join(" ");
}

/** The last look before stock changes: every wine, its number and its invoice, and what looks like a repeat. */
export function SaveCheck({ rows, venueName, warnings, history, reason, locked, onSave, onBack }: { rows: DeliveryRow[]; venueName: string; warnings: RepeatWarning[]; history: "ready" | "unavailable"; /** Why the person sees this without asking for it: something new turned up when they pressed save, or after a waiting row was sent again. */ reason: "changed" | "resumed" | null; locked: boolean; onSave: () => void; onBack: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const adding = rows.filter((row) => row.accepted !== "0"), none = rows.length - adding.length;
  return <section aria-labelledby="delivery-check-heading" className="mt-md rounded-card border border-rule-strong bg-surface p-md" data-delivery-check>
    <h4 id="delivery-check-heading" ref={heading} tabIndex={-1} className="font-serif text-subheading text-ink focus-ring">Is this right?</h4>
    <p className="mt-xs break-words text-control">{adding.length ? `${winesWord(adding.length)} will go into stock at ${venueName}.` : "Nothing will go into stock."}{none ? ` ${winesWord(none)} with none accepted will be marked and add nothing.` : ""}</p>
    {reason ? <p className="mt-sm text-body-sm text-risk-ink" role="alert">{reason === "changed" ? "Nothing was sent: past receipts changed while this was open. Look again before you save."
      : `${adding.length + none === 1 ? "This wine was" : "These wines were"} not sent yet. Past receipts were read again first. Look once more before you save.`}</p> : null}
    {history === "unavailable" ? <p className="mt-sm text-body-sm text-risk-ink" role="alert">Past receipts can’t be read right now, so a delivery that was already saved can’t be spotted. Check that this one is new.</p> : null}
    {warnings.length ? <p className="mt-sm text-control text-risk-ink" role="alert">{winesWord(warnings.length)} may already be in stock. Save only if {warnings.length === 1 ? "it" : "they"} came again.</p> : null}
    <ul className="mt-sm divide-y divide-rule">{rows.map((row) => { const warning = warnings.find((item) => item.rowId === row.id); return <li key={row.id} className="py-sm text-control">
      <p className="break-words"><span className="font-medium">{row.accepted === "0" ? "None accepted" : countWords(row)}</span> · {row.candidate ? wineWords(row.candidate) : row.product}</p>
      <p className="break-words text-body-sm text-grey">Row {row.sourceRow} · {row.sourceRef} · on the list: {row.sourceProduct || row.product}</p>
      {warning ? <p className="mt-2xs break-words text-body-sm text-risk-ink" data-repeat-invoice>{warningWords(row, warning)}</p> : null}
    </li>; })}</ul>
    <div className="mt-md flex flex-wrap gap-sm">
      <PressButton tone="primary" size="lg" disabled={locked} onClick={onSave}>{adding.length ? `Save ${winesWord(adding.length)} to stock` : `Mark ${winesWord(none)} as none accepted`}</PressButton>
      <PressButton size="lg" disabled={locked} onClick={onBack}>Go back to the list</PressButton>
    </div>
  </section>;
}

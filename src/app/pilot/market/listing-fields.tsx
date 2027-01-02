"use client";

import { useId } from "react";

import { INPUT } from "../setup/setup-api";
import { HistoryFields } from "./history-fields";
import type { HistoryLines } from "./history-lines";
import type { ListingProblems, ListingTyped } from "./listing-check";
import { RISK_NOTICE } from "./market-parts";
import { PriceFields } from "./price-fields";

/** What a listing says. What is typed stays in these fields only, because this may be a shared tablet. */
export function ListingFields({ bottleId, lines, typed, problems, disabled, onType }: {
  bottleId: string; lines: HistoryLines; typed: ListingTyped; problems: ListingProblems; disabled: boolean; onType: (typed: ListingTyped) => void;
}) {
  const id = useId();
  return (
    <div className="grid gap-lg">
      <PriceFields legend="Your price" hint="Leave it empty to wait for offers." reads="You ask" typed={typed} problems={problems} disabled={disabled} onType={(price) => onType({ ...typed, ...price })} />
      <div className="min-w-0">
        <label htmlFor={id} className="font-serif text-subheading font-bold">Your note</label>
        <p id={`${id}-hint`} className="text-control text-ink-soft">If you like, say how you kept it and how the label looks. Every member can read this.</p>
        <textarea
          id={id} name="note" rows={4} disabled={disabled} value={typed.note} onChange={({ target }) => onType({ ...typed, note: target.value })}
          aria-invalid={problems.note ? true : undefined} aria-describedby={problems.note ? `${id}-hint ${id}-problem` : `${id}-hint`} className={`${INPUT} py-sm`}
        />
        {problems.note ? <p id={`${id}-problem`} className={`mt-xs ${RISK_NOTICE}`}>{problems.note}</p> : null}
      </div>
      <HistoryFields bottleId={bottleId} lines={lines} ticked={typed.historyIds} problem={problems.historyIds} disabled={disabled} onTick={(historyIds) => onType({ ...typed, historyIds })} />
    </div>
  );
}

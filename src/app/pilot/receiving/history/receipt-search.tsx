"use client";
import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { startOfLocalDay } from "@/domains/pilot/receiving/history-groups";
import { ALL_RECEIPTS, HISTORY_SEARCH_MAX, historyFilterProblem, type HistoryFilter } from "@/domains/pilot/receiving/history-page";
import { cn } from "@/lib/utils";
import { INPUT } from "../receiving-styles";
import { buildReceiptDatePresets, resolveReceiptDatePreset, type ReceiptDatePreset } from "./receipt-presets";

const PRESET_CHIP = "inline-flex min-h-11 items-center rounded-pill border px-md text-control font-medium focus-ring disabled:cursor-not-allowed disabled:opacity-60";

/** Finds receipts by wine, producer, vintage or invoice, and by the day they were received. The last day is included. */
export function ReceiptSearch({ busy, onSearch }: { busy: boolean; onSearch: (filter: HistoryFilter) => void }) {
  const [text, setText] = useState(""); const [first, setFirst] = useState(""); const [last, setLast] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const presets = buildReceiptDatePresets();

  function runFilter(nextText: string, nextFirst: string, nextLast: string) {
    const from = nextFirst ? startOfLocalDay(nextFirst) : null, before = nextLast ? startOfLocalDay(nextLast, 1) : null;
    const filter = { ...ALL_RECEIPTS, search: nextText.trim(), from, before };
    const wrong = (nextFirst && !from) || (nextLast && !before) ? "Give each day as a full date." : historyFilterProblem(filter);
    setProblem(wrong);
    if (!wrong) onSearch(filter);
  }
  function submit() { runFilter(text, first, last); }
  function applyPreset(preset: ReceiptDatePreset) {
    const fresh = resolveReceiptDatePreset(preset.id);
    const active = (first === fresh.first && last === fresh.last) || (first === preset.first && last === preset.last);
    const nextFirst = active ? "" : fresh.first;
    const nextLast = active ? "" : fresh.last;
    setFirst(nextFirst);
    setLast(nextLast);
    runFilter(text, nextFirst, nextLast);
  }
  function clear() { setText(""); setFirst(""); setLast(""); setProblem(null); onSearch(ALL_RECEIPTS); }

  return <form role="search" aria-label="Past receipts" className="space-y-sm" onSubmit={(event) => { event.preventDefault(); submit(); }}>
    <label className="block text-control">Wine, producer or invoice number
      <input className={INPUT} type="search" maxLength={HISTORY_SEARCH_MAX} autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} /></label>
    <div role="group" aria-label="Quick date ranges" className="flex flex-wrap gap-xs">
      {presets.map((preset) => {
        const active = first === preset.first && last === preset.last;
        return (
          <button
            key={preset.id}
            type="button"
            disabled={busy}
            aria-pressed={active}
            onClick={() => applyPreset(preset)}
            className={cn(
              PRESET_CHIP,
              active ? "border-ink bg-surface-inverse text-on-inverse" : "border-rule-strong bg-surface text-ink hover:bg-wash",
            )}
          >
            {preset.label}
          </button>
        );
      })}
    </div>
    <div className="grid gap-sm sm:grid-cols-2">
      <label className="block min-w-0 text-control">Received from<input className={INPUT} type="date" value={first} onChange={(event) => setFirst(event.target.value)} /></label>
      <label className="block min-w-0 text-control">Received up to<input className={INPUT} type="date" value={last} onChange={(event) => setLast(event.target.value)} /></label>
    </div>
    <p className="text-control text-grey">Days follow this device’s clock.</p>
    <div className="flex flex-wrap gap-sm"><PressButton type="submit" busy={busy}>Search receipts</PressButton>
      {text || first || last ? <PressButton disabled={busy} onClick={clear}>Clear search</PressButton> : null}</div>
    {problem ? <p role="alert" className="text-control text-risk-ink">{problem}</p> : null}
  </form>;
}

"use client";
import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { startOfLocalDay } from "@/domains/pilot/receiving/history-groups";
import { ALL_RECEIPTS, HISTORY_SEARCH_MAX, historyFilterProblem, type HistoryFilter } from "@/domains/pilot/receiving/history-page";
import { INPUT } from "../receiving-styles";

/** Finds receipts by wine, producer, vintage or invoice, and by the day they were received. The last day is included. */
export function ReceiptSearch({ busy, onSearch }: { busy: boolean; onSearch: (filter: HistoryFilter) => void }) {
  const [text, setText] = useState(""); const [first, setFirst] = useState(""); const [last, setLast] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  function submit() {
    const from = first ? startOfLocalDay(first) : null, before = last ? startOfLocalDay(last, 1) : null;
    const filter = { ...ALL_RECEIPTS, search: text.trim(), from, before };
    const wrong = (first && !from) || (last && !before) ? "Give each day as a full date." : historyFilterProblem(filter);
    setProblem(wrong);
    if (!wrong) onSearch(filter);
  }
  function clear() { setText(""); setFirst(""); setLast(""); setProblem(null); onSearch(ALL_RECEIPTS); }
  return <form role="search" aria-label="Past receipts" className="space-y-sm" onSubmit={(event) => { event.preventDefault(); submit(); }}>
    <label className="block text-control">Wine, producer or invoice number
      <input className={INPUT} type="search" maxLength={HISTORY_SEARCH_MAX} autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} /></label>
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

"use client";

import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { CostCurrency } from "@/domains/pilot/receiving/cost";
import type { LeftOut, PlanLine } from "@/domains/setup/cellar-import/plan";
import { describeVintage, describeVolume } from "@/domains/setup/wine-csv";
import { cn } from "@/lib/utils";
import { INPUT } from "../setup-api";
import { counted, fileNotes, notedLines, totalsOf, valueWords } from "./review-words";
import type { Review } from "./use-cellar-import";

const ROWS_SHOWN = 100;

export function CellarReview({ review, venueName, listedWines, onRename, onCurrency, onSave, onChoose, onStop }: {
  review: Review; venueName: string; listedWines: number;
  onRename: (from: string, to: string) => void; onCurrency: (currency: CostCurrency) => void; onSave: () => void; onChoose: () => void; onStop: () => void;
}) {
  const { file, plan, lines, currency, choices, doubts } = review;
  const totals = useMemo(() => totalsOf(lines), [lines]);
  const notes = useMemo(() => fileNotes(plan, lines), [plan, lines]);
  const noted = useMemo(() => notedLines(lines), [lines]);
  const needsCurrency = plan.hasCost && currency === null;
  const facts = [
    ["Wines", totals.wines.toLocaleString("en")], ["Bottles", totals.bottles.toLocaleString("en")], ["Producers", totals.producers.toLocaleString("en")],
    ...(plan.hasCost ? [["Cost value", currency === null ? "Choose a currency" : valueWords(totals.value, currency)]] : []),
  ];
  return (
    <div className="grid gap-md">
      <div>
        <h3 id="cellar-import" className="font-serif text-subheading">Check before saving</h3>
        <p className="break-words text-control text-ink-soft">{file.name}. Nothing is saved until you press the button below.</p>
      </div>
      <dl className="grid grid-cols-2 gap-x-md gap-y-sm border-y border-rule py-sm sm:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0"><dt className="text-control text-ink-soft">{label}</dt><dd className="break-words text-control font-semibold tabular-nums">{value}</dd></div>
        ))}
      </dl>
      {plan.hasCost && choices.length > 1 ? (
        <label className="block text-control">Currency of the costs
          <SelectField className={INPUT} value={currency ?? ""} onChange={(event) => onCurrency(event.target.value as CostCurrency)}>
            <option value="" disabled>Choose a currency</option>
            {choices.map((code) => <option key={code} value={code}>{code}</option>)}
          </SelectField>
        </label>
      ) : null}
      {listedWines > 0 ? <p className="text-control text-risk-ink">{`${venueName} already has ${counted(listedWines, "wine")}. These bottles are added to what is there. Only this same file, unchanged, is never counted twice.`}</p> : null}
      {notes.length > 0 ? <ul className="grid gap-2xs text-control text-ink-soft">{notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
      {doubts.length > 0 ? <Doubts rows={doubts} lines={lines} onRename={onRename} /> : null}
      <LeftOutRows rows={plan.leftOut} />
      {noted.length > 0 ? (
        <Fold title={`Read differently · ${noted.length.toLocaleString("en")}`}>
          <Rows className="border-t border-rule" rows={noted}>{(line) => (
            <li key={line.row} className="border-b border-rule py-xs text-control"><span className="block break-words font-medium">Row {line.row}: {line.producer} · {line.wine}</span>{line.notes.map((note) => <span key={note.kind} className="block break-words text-ink-soft">{note.text}</span>)}</li>
          )}</Rows>
        </Fold>
      ) : null}
      <Fold title="See every wine"><EveryWine lines={lines} currency={currency} /></Fold>
      {needsCurrency ? <p className="text-control text-risk-ink">Choose the currency of the costs first.</p> : null}
      <div className="flex flex-wrap gap-sm">
        <PressButton tone="primary" size="lg" disabled={needsCurrency || lines.length === 0} onClick={onSave}>Save {counted(lines.length, "wine")}</PressButton>
        <PressButton size="lg" onClick={onChoose}>Choose another file</PressButton>
        <PressButton size="lg" onClick={onStop}>Stop here</PressButton>
      </div>
    </div>
  );
}

/** A part that is drawn only once it is opened: a thousand rows cost nothing until somebody looks. */
function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-sm text-control font-medium focus-ring">{title}<ChevronDown size={24} strokeWidth={2} aria-hidden="true" className={cn("shrink-0 text-ink-soft motion-safe:transition-transform motion-safe:duration-200", open && "rotate-180")} /></summary>
      {open ? <div className="mt-xs grid gap-sm">{children}</div> : null}
    </details>
  );
}

/** The first hundred rows, and the next hundred each time somebody asks. */
function Rows<T>({ rows, className, children }: { rows: T[]; className: string; children: (row: T) => React.ReactNode }) {
  const [shown, setShown] = useState(ROWS_SHOWN);
  const rest = rows.length - shown;
  return (
    <>
      <ul className={className}>{rows.slice(0, shown).map(children)}</ul>
      {rest > 0 ? (
        <div className="flex flex-wrap items-center gap-sm text-control text-ink-soft">
          <PressButton onClick={() => setShown(shown + ROWS_SHOWN)}>Show {Math.min(rest, ROWS_SHOWN)} more</PressButton>
          {`Showing ${shown.toLocaleString("en")} of ${rows.length.toLocaleString("en")}.`}
        </div>
      ) : null}
    </>
  );
}

function LeftOutRows({ rows }: { rows: LeftOut[] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="cellar-left-out" className="rounded-card border border-risk-ink bg-risk-wash p-md">
      <h4 id="cellar-left-out" className="text-control font-medium text-risk-ink">{counted(rows.length, "row")} won&apos;t be saved</h4>
      <Rows className="mt-xs grid gap-2xs text-control" rows={rows}>{(row) => <li key={row.row} className="break-words">Row {row.row}: {row.text} — {row.reason}</li>}</Rows>
    </section>
  );
}

function Doubts({ rows, lines, onRename }: { rows: number[]; lines: PlanLine[]; onRename: (from: string, to: string) => void }) {
  const byRow = useMemo(() => new Map(lines.map((line) => [line.row, line])), [lines]);
  return (
    <section aria-labelledby="cellar-doubts">
      <h4 id="cellar-doubts" className="text-control font-medium">Producers to check · {rows.length}</h4>
      <p className="text-control text-ink-soft">The sheet writes producer and wine together. Keep only the producer&apos;s name here; the rest becomes the wine.</p>
      <ul className="mt-xs border-t border-rule">
        {rows.map((row) => { const line = byRow.get(row); return line ? <Doubt key={row} line={line} onRename={onRename} /> : null; })}
      </ul>
    </section>
  );
}

function Doubt({ line, onRename }: { line: PlanLine; onRename: (from: string, to: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const commit = () => { if (typed !== null && typed.trim() !== "" && typed !== line.producer) onRename(line.producer, typed); setTyped(null); };
  return (
    <li className="border-b border-rule py-sm">
      <label className="block text-control"><span className="break-words">{line.full ?? line.wine}</span>
        <input className={INPUT} value={typed ?? line.producer} autoComplete="off" onChange={(event) => setTyped(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") commit(); }} />
      </label>
      <p className="mt-2xs break-words text-control text-ink-soft">Wine: {line.wine}</p>
    </li>
  );
}

function EveryWine({ lines, currency }: { lines: PlanLine[]; currency: string | null }) {
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length === 0 ? lines : lines.filter((line) => {
    const text = `${line.producer} ${line.wine} ${describeVintage(line)}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <>
      <label className="block text-control">Find a wine or producer<input className={INPUT} type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <Rows key={query} className="border-t border-rule" rows={found}>
        {(line) => (
          <li key={line.row} className="border-b border-rule py-xs text-control">
            <span className="block break-words font-medium">{line.producer} · {line.wine}</span>
            <span className="block tabular-nums text-ink-soft">{[describeVintage(line), describeVolume(line.volumeMl), counted(line.bottles, "bottle"), ...(line.costMinor !== null && currency ? [`${valueWords(BigInt(line.costMinor), currency)} each`] : [])].join(" · ")}</span>
          </li>
        )}
      </Rows>
      {found.length === 0 ? <p className="text-control">Nothing matches.</p> : null}
    </>
  );
}

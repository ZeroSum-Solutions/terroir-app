import { useId, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { PurchasingRow, WindowDays } from "@/domains/analytics/market/history";
import { vintageWord } from "../service/service-words";
import { costFacts, costSummary, evidenceFacts, lastsNote, lastsWords, mlWords, onHandWords, whyNotKnown, type Fact } from "./purchasing-words";
import type { CostView } from "./use-cost-check";

const LABEL = "text-body-sm text-ink-soft";

function Facts({ facts }: { facts: Fact[] }) {
  return <dl className="grid gap-sm @2xl:grid-cols-2">
    {facts.map(({ label, value }) => <div key={label} className="min-w-0"><dt className={LABEL}>{label}</dt><dd className="break-words text-control text-ink">{value}</dd></div>)}
  </dl>;
}

/** One wine in one size. Columns follow the width of the list, so a phone gets two and a wide screen gets one line. */
export function PurchasingRowCard({ row, days, name, open, costs, margins, onToggle }: {
  row: PurchasingRow; days: WindowDays;
  /** Names the wine for a screen reader, and tells two alike ones apart. */
  name: string;
  open: boolean; onToggle: () => void;
  /** Any other than "shown" keeps every figure about cost off the screen. */
  costs: CostView;
  /** Margins on this wine's list prices, shown only beside a cost. */
  margins: ReactNode;
}) {
  const detailId = useId();
  const cost = row.cost && costSummary(row.cost);
  const note = lastsNote(row, days);
  const why = whyNotKnown(row, days);
  return (
    <li data-package-id={row.packageId} className="min-w-0 rounded-card border border-rule bg-surface p-md shadow-card">
      <div className="@3xl:grid @3xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] @3xl:gap-md">
        <div className="min-w-0">
          <p className="break-words text-control text-ink-soft">{row.producerName}</p>
          <h3 className="break-words font-serif text-body-lg text-ink">{row.wineName}</h3>
          <p className="break-words text-control text-ink">{vintageWord(row)} · {row.volumeMl} ml</p>
        </div>
        <dl className={`mt-sm grid grid-cols-2 gap-sm @3xl:mt-0 ${cost ? "@3xl:grid-cols-4" : "@3xl:grid-cols-3"}`}>
          <div className="min-w-0"><dt className={LABEL}>Days left</dt><dd className="break-words text-control font-semibold text-ink">{lastsWords(row)}{note ? <span className="block text-body-sm font-normal text-ink-soft">{note}</span> : null}</dd></div>
          <div className="min-w-0"><dt className={LABEL}>On hand</dt><dd className="break-words text-control text-ink">{onHandWords(row)}</dd></div>
          <div className="min-w-0"><dt className={LABEL}>Poured in {days} days</dt><dd className="break-words text-control text-ink">{mlWords(row.usageMl)}</dd></div>
          {cost ? <div className="min-w-0"><dt className={LABEL}>Latest cost</dt><dd className="break-words text-control text-ink">{costs === "checking" ? "Checking…" : costs === "hidden" ? "Hidden until your access is checked" : cost.latest}{costs === "shown" && cost.change ? <span className="block text-body-sm text-ink-soft">{cost.change}</span> : null}</dd></div> : null}
        </dl>
      </div>
      <PressButton size="sm" className="mt-sm" aria-expanded={open} aria-controls={open ? detailId : undefined} onClick={onToggle}>
        {open ? "Hide details" : "Show details"}<span className="sr-only"> for {name}</span>
      </PressButton>
      {open ? <div id={detailId} role="group" aria-label={`Details for ${name}`} className="mt-md space-y-md border-t border-rule pt-md">
        {why ? <p className="break-words text-control text-ink">{why}</p> : null}
        <Facts facts={evidenceFacts(row, days)} />
        {row.cost ? <>{costs === "shown" ? <Facts facts={costFacts(row.cost)} /> : null}{margins}</> : null}
      </div> : null}
    </li>
  );
}

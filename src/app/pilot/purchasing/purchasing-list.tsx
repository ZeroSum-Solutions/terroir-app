import { useId, useMemo, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { MIN_HISTORY_DAYS } from "@/domains/analytics/market/history";
import { plural, refsFor } from "../service/service-words";
import type { PurchasingFigures } from "./purchasing-api";
import { groupRows, searchRows } from "./purchasing-order";
import { PurchasingMargins } from "./purchasing-margins";
import { PurchasingRowCard } from "./purchasing-row";
import { groupWords, timeInSentence, wineWords } from "./purchasing-words";
import { useCostCheck } from "./use-cost-check";

/** What someone typed and opened. The owner of the screen keeps it, so a new period or a re-check does not lose it. */
export type ListView = { query: string; open: string | null };

/** Screen-reader names. Two rows that read the same gain the end of their id. */
function rowNames(data: PurchasingFigures): Map<string, string> {
  const seen = new Map<string, number>();
  for (const row of data.rows) seen.set(wineWords(row), (seen.get(wineWords(row)) ?? 0) + 1);
  const ref = refsFor(data.rows.map((row) => row.packageId));
  return new Map(data.rows.map((row) => {
    const words = wineWords(row);
    return [row.packageId, (seen.get(words) ?? 0) > 1 ? `${words} (${ref(row.packageId)})` : words];
  }));
}

/** Said once for the whole list when it holds for every wine in it. */
function ListNotes({ data }: { data: PurchasingFigures }) {
  const noStock = data.rows.every((row) => row.onHand.state === "unknown");
  const tooNew = data.rows.some((row) => row.daysOfSupply.state === "not_enough_history");
  return <>
    {noStock ? <p role="alert" className="rounded-lg border border-risk-ink/35 bg-risk-wash p-sm text-control text-risk-ink">
      Stock can’t be confirmed for any wine here right now, so nothing below says how much is left. Refresh to try again.
    </p> : null}
    {tooNew ? <p className="rounded-lg border border-rule bg-surface-raised p-sm text-control text-ink">
      Days left needs at least {MIN_HISTORY_DAYS} days of history. {data.historyStart ? `The first delivery here was ${timeInSentence(data.historyStart)}.` : "No delivery on record here still counts."}
    </p> : null}
  </>;
}

export function PurchasingList({ data, view, onView, onCostRefused, onAccessLost }: {
  data: PurchasingFigures; view: ListView; onView: (next: ListView) => void;
  /** This person may not see cost any more. */ onCostRefused: () => void;
  /** More than cost is gone, or someone else is signed in. */ onAccessLost: () => void;
}) {
  const prefix = useId();
  const box = useRef<HTMLInputElement>(null);
  const days = data.window.days;
  const check = useCostCheck(data, view.open, onCostRefused, onAccessLost);
  const names = useMemo(() => rowNames(data), [data]);
  const shown = useMemo(() => searchRows(data.rows, view.query), [data, view.query]);
  const groups = useMemo(() => groupRows(shown), [shown]);

  if (data.rows.length === 0) {
    return <section className="rounded-card border border-rule bg-surface p-lg shadow-card">
      <h2 className="font-serif text-subheading text-ink">No wines to show yet</h2>
      <p className="mt-xs text-control text-ink-soft">No delivery is on record at this venue. Wines show up here once a delivery is saved on the Receive screen.</p>
    </section>;
  }

  /** A wine never opens with the costs of before it was checked. */
  const toggle = (row: PurchasingFigures["rows"][number]) => {
    const opens = view.open !== row.packageId;
    onView({ ...view, open: opens ? row.packageId : null });
    if (opens && row.cost) check.again();
  };
  // A wine the search hides closes, instead of opening again later.
  const search = (query: string) => onView({ query, open: view.open !== null && searchRows(data.rows, query).some((row) => row.packageId === view.open) ? view.open : null });
  return (
    <div className="@container flex min-w-0 flex-col gap-lg">
      <ListNotes data={data} />
      <div className="min-w-0">
        <label className="block text-control font-medium text-ink">Search wines
          <input ref={box} type="search" value={view.query} maxLength={200} placeholder="Producer, wine, vintage or size" onChange={(event) => search(event.target.value)}
            className="mt-xs min-h-11 w-full min-w-0 rounded-pill border border-edge bg-surface-raised px-md text-base text-ink transition-colors placeholder:text-grey hover:border-mark/50 focus:bg-surface focus-ring" />
        </label>
        <p role="status" className="mt-sm text-body-sm text-ink-soft">
          {shown.length === 0 ? "No wine matches this search." : `Showing ${shown.length} of ${plural(data.rows.length, "wine")}`}
        </p>
        {shown.length === 0 ? <PressButton size="sm" className="mt-sm" onClick={() => { search(""); box.current?.focus(); }}>Clear search</PressButton> : null}
      </div>
      {groups.map(({ group, rows }) => {
        const words = groupWords(group, days), headingId = `${prefix}-${group}`;
        return <section key={group} aria-labelledby={headingId} className="flex min-w-0 flex-col gap-sm">
          <div><h2 id={headingId} className="font-serif text-subheading text-ink">{words.title} ({rows.length})</h2>
            <p className="text-body-sm text-ink-soft">{words.hint}</p></div>
          <ul aria-labelledby={headingId} className="grid min-w-0 gap-sm">
            {rows.map((row) => <PurchasingRowCard key={row.packageId} row={row} days={days} name={names.get(row.packageId) ?? wineWords(row)}
              margins={<PurchasingMargins packageId={row.packageId} check={check} />} costs={check.costs}
              open={view.open === row.packageId} onToggle={() => toggle(row)} />)}
          </ul>
        </section>;
      })}
    </div>
  );
}

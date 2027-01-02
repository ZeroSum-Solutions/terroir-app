import { Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { MIN_HISTORY_DAYS } from "@/domains/analytics/market/history";
import { plural, refsFor } from "../service/service-words";
import type { PurchasingFigures } from "./purchasing-api";
import {
  countPurchasingFilters,
  filterIndexedRows,
  GROUPS,
  groupRows,
  indexPurchasingRows,
  matchIndexedRows,
  type PurchasingFilter,
} from "./purchasing-order";
import { PurchasingRowCard } from "./purchasing-row";
import { groupWords, timeInSentence, wineWords } from "./purchasing-words";

/** What someone typed, filtered, and opened. The owner of the screen keeps it, so a new period or a re-check does not lose it. */
export type ListView = { query: string; filter: PurchasingFilter; open: string | null };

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

const CHIP_BASE = "inline-flex min-h-11 items-center rounded-pill border px-3.5 text-body-sm font-medium tracking-tight transition-colors duration-150 focus-ring";
const CHIP_ACTIVE = "border-surface-inverse bg-surface-inverse text-on-inverse";
const CHIP_IDLE = "border-rule bg-surface-raised text-ink-soft hover:border-mark/50 hover:bg-surface hover:text-ink";

export function PurchasingList({ data, view, onView }: { data: PurchasingFigures; view: ListView; onView: (next: ListView) => void }) {
  const prefix = useId();
  const searchId = useId();
  const box = useRef<HTMLInputElement>(null);
  const filterHadFocus = useRef(false);
  const days = data.window.days;
  const names = useMemo(() => rowNames(data), [data]);
  const indexed = useMemo(() => indexPurchasingRows(data.rows), [data.rows]);
  const totalCounts = useMemo(() => countPurchasingFilters(indexed), [indexed]);
  // Cost chips only exist when this response includes cost figures, so cost words never appear for roles without cost access.
  const hasCostData = useMemo(() => data.rows.some((row) => row.cost !== undefined), [data.rows]);
  const effectiveFilter: PurchasingFilter = view.filter === "cost_up" && !hasCostData ? "all" : view.filter;

  const searchMatched = useMemo(() => matchIndexedRows(indexed, view.query), [indexed, view.query]);
  const counts = useMemo(() => countPurchasingFilters(searchMatched), [searchMatched]);
  const shown = useMemo(() => filterIndexedRows(searchMatched, effectiveFilter), [searchMatched, effectiveFilter]);
  const groups = useMemo(() => groupRows(shown), [shown]);

  const filterOptions = useMemo(() => {
    const chips: { id: PurchasingFilter; label: string; count: number }[] = [];
    for (const group of GROUPS) {
      if (totalCounts.byGroup[group] > 0 || effectiveFilter === group) {
        chips.push({ id: group, label: groupWords(group, days).title, count: counts.byGroup[group] });
      }
    }
    if (hasCostData && (totalCounts.costUp > 0 || effectiveFilter === "cost_up")) {
      chips.push({ id: "cost_up", label: "Cost up", count: counts.costUp });
    }
    return chips;
  }, [totalCounts, counts, days, hasCostData, effectiveFilter]);

  const showFilterBar = filterOptions.length >= 2 || effectiveFilter !== "all";
  const filterSignature = showFilterBar ? filterOptions.map((option) => option.id).join(",") : "";
  const prevSignature = useRef(filterSignature);
  useEffect(() => {
    const prev = prevSignature.current;
    prevSignature.current = filterSignature;
    if (prev !== filterSignature && filterHadFocus.current && (!document.activeElement || document.activeElement === document.body)) {
      if (!showFilterBar) filterHadFocus.current = false;
      box.current?.focus();
    }
  }, [filterSignature, showFilterBar]);

  if (data.rows.length === 0) {
    return <section className="rounded-card border border-rule bg-surface p-lg shadow-card">
      <h2 className="font-serif text-subheading text-ink">No wines to show yet</h2>
      <p className="mt-xs text-control text-ink-soft">No delivery is on record at this venue. Wines show up here once a delivery is saved on the Receive screen.</p>
    </section>;
  }

  // A wine hidden by search or a filter closes, instead of opening again later.
  const applyView = (query: string, filter: PurchasingFilter) => {
    const matched = matchIndexedRows(indexed, query);
    const nextVisible = filterIndexedRows(matched, filter);
    const open = view.open !== null && nextVisible.some((row) => row.packageId === view.open) ? view.open : null;
    onView({ query, filter, open });
  };
  const chooseFilter = (next: PurchasingFilter) => {
    const resolved = next !== "all" && effectiveFilter === next ? "all" : next;
    applyView(view.query, resolved);
  };
  const clearAll = () => {
    applyView("", "all");
    box.current?.focus();
  };

  const hasQuery = view.query.trim().length > 0;
  const emptyMessage = effectiveFilter === "all"
    ? "No wine matches this search."
    : hasQuery
      ? "No wine matches these filters."
      : "No wine matches this filter.";
  const clearLabel = effectiveFilter === "all" ? "Clear search" : "Clear filters";

  return (
    <div className="@container flex min-w-0 flex-col gap-lg">
      <ListNotes data={data} />
      <div className="min-w-0">
        <label htmlFor={searchId} className="block text-control font-medium text-ink">Search wines</label>
        <div className="relative mt-xs">
          <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-soft" />
          <input
            ref={box}
            id={searchId}
            type="search"
            value={view.query}
            maxLength={200}
            autoComplete="off"
            enterKeyHint="search"
            placeholder="Producer, wine, vintage or size"
            onChange={(event) => applyView(event.target.value, effectiveFilter)}
            className={`min-h-11 w-full min-w-0 rounded-pill border border-edge bg-surface-raised pl-10 text-base text-ink transition-colors placeholder:text-grey hover:border-mark/50 focus:bg-surface focus-ring [&::-webkit-search-cancel-button]:appearance-none ${view.query ? "pr-12" : "pr-md"}`}
          />
          {view.query ? (
            <button
              type="button"
              aria-label="Clear wine search"
              onClick={() => { applyView("", effectiveFilter); box.current?.focus(); }}
              className="absolute right-0.5 top-1/2 grid min-h-11 min-w-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
            >
              <X size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {showFilterBar ? (
          <div
            role="group"
            aria-label="Filter wines"
            className="mt-sm flex min-w-0 flex-wrap items-center gap-xs"
            onFocusCapture={() => { filterHadFocus.current = true; }}
            onBlurCapture={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) filterHadFocus.current = false;
            }}
          >
            <button
              type="button"
              aria-pressed={effectiveFilter === "all"}
              onClick={() => chooseFilter("all")}
              className={`${CHIP_BASE} ${effectiveFilter === "all" ? CHIP_ACTIVE : CHIP_IDLE}`}
            >
              All ({counts.all})
            </button>
            {filterOptions.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={effectiveFilter === option.id}
                onClick={() => chooseFilter(option.id)}
                className={`${CHIP_BASE} ${effectiveFilter === option.id ? CHIP_ACTIVE : CHIP_IDLE}`}
              >
                {option.label} ({option.count})
              </button>
            ))}
          </div>
        ) : null}
        <p role="status" className="mt-sm text-body-sm text-ink-soft">
          {shown.length === 0 ? emptyMessage : `Showing ${shown.length} of ${plural(data.rows.length, "wine")}`}
        </p>
        {shown.length === 0 ? <PressButton size="sm" className="mt-sm" onClick={clearAll}>{clearLabel}</PressButton> : null}
      </div>
      {groups.map(({ group, rows }) => {
        const words = groupWords(group, days), headingId = `${prefix}-${group}`;
        return <section key={group} aria-labelledby={headingId} className="flex min-w-0 flex-col gap-sm">
          <div><h2 id={headingId} className="font-serif text-subheading text-ink">{words.title} ({rows.length})</h2>
            <p className="text-body-sm text-ink-soft">{words.hint}</p></div>
          <ul aria-labelledby={headingId} className="grid min-w-0 gap-sm">
            {rows.map((row) => <PurchasingRowCard key={row.packageId} row={row} days={days} name={names.get(row.packageId) ?? wineWords(row)}
              open={view.open === row.packageId} onToggle={() => onView({ ...view, filter: effectiveFilter, open: view.open === row.packageId ? null : row.packageId })} />)}
          </ul>
        </section>;
      })}
    </div>
  );
}

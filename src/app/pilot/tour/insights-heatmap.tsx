"use client";

import type { CSSProperties } from "react";
import type { Group, Measure } from "./windows";
import { pct, plural, usd } from "./windows";
import "./insights.css";

type Props = {
  groups: Group[];
  years: number[];
  currentYear: number;
  peak: number;
  measure: Measure;
  selected: string;
  /** Id of the drilldown region each row updates. */
  controls: string;
  onPick: (key: string) => void;
};

/**
 * The lightest filled step is a 50% mix, which holds at least 3:1 against an
 * empty year and against the card in both themes, so a small amount never
 * reads as nothing.
 */
export const MIN_SHADE = 50;
const RAMP = [50, 63, 75, 88, 100];

export function amountText(amount: number, measure: Measure) {
  return measure === "bottles" ? plural(amount, "bottle") : usd.format(amount);
}

/** Plain-language reading of one row, so the chart never depends on shade alone. */
export function rowReading(group: Group, years: number[], measure: Measure) {
  const open = group.cells.map((amount, i) => ({ amount, year: years[i] })).filter((c) => c.amount > 0);
  if (open.length === 0) return `Nothing drinkable between ${years[0]} and ${years[years.length - 1]}.`;
  const most = open.reduce((m, c) => (c.amount > m.amount ? c : m), open[0]);
  return `Drinkable from ${open[0].year} to ${open[open.length - 1].year}, most in ${most.year} with ${amountText(most.amount, measure)}.`;
}

export function shadeStep(amount: number, peak: number): number {
  return amount > 0 && peak > 0 ? Math.round(MIN_SHADE + (100 - MIN_SHADE) * Math.min(1, amount / peak)) : 0;
}

function shade(amount: number, peak: number): CSSProperties {
  return { "--tour-v": `${shadeStep(amount, peak)}%` } as CSSProperties;
}

export function InsightsHeatmap({ groups, years, currentYear, peak, measure, selected, controls, onPick }: Props) {
  const span = years.length;
  const nowIndex = years.indexOf(currentYear);
  const total = groups.reduce((s, g) => s + (measure === "bottles" ? g.bottles : g.value), 0);
  const nowLeft = nowIndex >= 0 ? ((nowIndex + 0.5) / span) * 100 : null;

  return (
    <div className="flex flex-col gap-sm">
      <div className="flex flex-wrap items-center justify-between gap-xs">
        <h2 id="tour-heat-title" className="font-serif text-subheading text-ink">Drinkable by year</h2>
        <p className="flex items-center gap-2xs text-caption text-grey" aria-hidden="true">
          <span>Less</span>
          <span className="tour-heat-strip w-20">
            {RAMP.map((v) => (
              <span key={v} className="tour-heat-cell" style={{ "--tour-v": `${v}%` } as CSSProperties} />
            ))}
          </span>
          <span>More {measure === "bottles" ? "bottles" : "value"}</span>
        </p>
      </div>
      <p className="sr-only">
        Each row lists the years from {years[0]} to {years[span - 1]}. The outlined year is {currentYear}.
      </p>

      <ul aria-labelledby="tour-heat-title" className="flex flex-col gap-2xs">
        {groups.map((g) => {
          const size = measure === "bottles" ? g.bottles : g.value;
          return (
            <li key={g.key}>
              <button
                type="button"
                aria-pressed={selected === g.key}
                aria-controls={controls}
                onClick={() => onPick(g.key)}
                className="grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-sm gap-y-xs rounded-md border border-transparent px-xs py-xs text-left hover:bg-surface-raised focus-ring aria-pressed:border-edge aria-pressed:bg-surface-raised"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-body text-ink">{g.label}</span>
                  <span className={g.past > 0 ? "text-caption text-risk-ink" : "text-caption text-grey"}>
                    {g.past > 0 && g.key !== "past" ? `${g.past} past the window · ${g.hint}` : g.hint}
                  </span>
                </span>
                <span className="flex flex-col items-end">
                  <span className="tabular text-body-sm text-ink">{amountText(size, measure)}</span>
                  <span className="tabular text-caption text-grey">
                    {pct(size, total)}%<span className="sr-only"> of the total</span>
                  </span>
                </span>
                <span className="tour-heat-strip col-span-2 w-full" aria-hidden="true">
                  {g.cells.map((amount, i) => (
                    <span
                      key={years[i]}
                      className="tour-heat-cell"
                      data-now={i === nowIndex ? "" : undefined}
                      data-year={years[i]}
                      style={shade(amount, peak)}
                    />
                  ))}
                </span>
                <span className="sr-only">{rowReading(g, years, measure)}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="relative h-5 px-xs text-caption text-grey tabular" aria-hidden="true">
        <span className="relative block h-full">
          {nowLeft === null || nowLeft > 14 ? <span className="absolute left-0">{years[0]}</span> : null}
          {nowLeft !== null ? (
            <span className="absolute -translate-x-1/2 font-medium text-ink" style={{ left: `${nowLeft}%` }}>
              {currentYear}
            </span>
          ) : null}
          {nowLeft === null || nowLeft < 80 ? <span className="absolute right-0">{years[span - 1]}</span> : null}
        </span>
      </div>
    </div>
  );
}

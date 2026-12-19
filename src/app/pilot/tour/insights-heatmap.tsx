"use client";

import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import type { Group, Measure } from "./windows";
import { pct, plural, usd } from "./windows";
import "./insights.css";

type Props = {
  groups: Group[];
  years: number[];
  currentYear: number;
  measure: Measure;
  selected: string;
  /** Id of the drilldown region each group button updates. */
  controls: string;
  onPick: (key: string) => void;
};

/**
 * Strongest tint behind a number, as a percentage of the primary token mixed
 * into the card. Kept light so the number on top keeps its contrast in both
 * themes; the number, not the tint, carries the reading.
 */
export const MAX_TINT = 24;

export function amountText(amount: number, measure: Measure) {
  return measure === "bottles" ? plural(amount, "bottle") : usd.format(amount);
}

function cellText(amount: number, measure: Measure) {
  return measure === "bottles" ? String(amount) : usd.format(amount);
}

/** Plain-language reading of one group, read out with its button. */
export function rowReading(group: Group, years: number[], measure: Measure) {
  const open = group.cells.map((amount, i) => ({ amount, year: years[i] })).filter((c) => c.amount > 0);
  if (open.length === 0) return `Nothing drinkable between ${years[0]} and ${years[years.length - 1]}.`;
  const most = open.reduce((m, c) => (c.amount > m.amount ? c : m), open[0]);
  return `Drinkable from ${open[0].year} to ${open[open.length - 1].year}, most in ${most.year} with ${amountText(most.amount, measure)}.`;
}

/** Tint step for one cell: none for an empty year, otherwise 4% up to MAX_TINT by share of the column's peak. */
export function tintStep(amount: number, peak: number): number {
  if (amount <= 0 || peak <= 0) return 0;
  return Math.round(4 + (MAX_TINT - 4) * Math.min(1, amount / peak));
}

function tint(amount: number, peak: number): CSSProperties {
  return { "--tour-v": `${tintStep(amount, peak)}%` } as CSSProperties;
}

/**
 * The drinking-window view: a list of groups to pick from, then a table of
 * the picked group and the whole cellar, year by year, with the number in
 * every cell. A light tint sits behind each number as a second cue only.
 */
export function InsightsHeatmap({ groups, years, currentYear, measure, selected, controls, onPick }: Props) {
  const size = (g: Group) => (measure === "bottles" ? g.bottles : g.value);
  const total = groups.reduce((s, g) => s + size(g), 0);
  const group = groups.find((g) => g.key === selected) ?? groups[0];
  const whole = years.map((_, i) => groups.reduce((s, g) => s + g.cells[i], 0));
  const groupPeak = Math.max(0, ...(group?.cells ?? []));
  const wholePeak = Math.max(0, ...whole);
  const unit = measure === "bottles" ? "bottles" : "value";

  return (
    <div className="flex min-w-0 flex-col gap-md">
      <h2 id="tour-heat-title" className="font-serif text-subheading text-ink">Drinkable by year</h2>

      <ul aria-label="Groups" className="flex flex-col gap-2xs">
        {groups.map((g) => (
          <li key={g.key}>
            <button
              type="button"
              aria-pressed={selected === g.key}
              aria-controls={controls}
              onClick={() => onPick(g.key)}
              className="grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-sm rounded-md border border-transparent px-xs py-xs text-left hover:bg-surface-raised focus-ring aria-pressed:border-edge aria-pressed:bg-surface-raised"
            >
              <span className="flex min-w-0 flex-col">
                <span className="text-body text-ink">{g.label}</span>
                <span className={g.past > 0 ? "text-caption text-risk-ink" : "text-caption text-grey"}>
                  {g.past > 0 && g.key !== "past" ? `${g.past} past the window · ${g.hint}` : g.hint}
                </span>
              </span>
              <span className="flex flex-col items-end">
                <span className="tabular text-body-sm text-ink">{amountText(size(g), measure)}</span>
                <span className="tabular text-caption text-grey">
                  {pct(size(g), total)}%<span className="sr-only"> of the total</span>
                </span>
              </span>
              <span className="sr-only">{rowReading(g, years, measure)}</span>
            </button>
          </li>
        ))}
      </ul>

      {group ? (
        <table className="w-full table-fixed border-collapse text-body-sm">
          <caption className="pb-xs text-left text-caption text-grey">
            Sealed {unit} inside the drinking window each year, {years[0]} to {years[years.length - 1]}.
          </caption>
          <thead>
            <tr className="border-b border-rule text-caption text-grey">
              <th scope="col" className="w-[5.5rem] py-2xs pr-xs text-left font-medium">Year</th>
              <th scope="col" className="py-2xs pr-xs text-right font-medium">{group.label}</th>
              <th scope="col" className="py-2xs text-right font-medium">Whole cellar</th>
            </tr>
          </thead>
          <tbody>
            {years.map((year, i) => {
              const now = year === currentYear;
              return (
                <tr key={year} className={cn("border-b border-rule", now && "font-semibold")}>
                  <th scope="row" className="tabular py-2xs pr-xs text-left font-[inherit] text-ink">
                    {year}
                    {now ? <span className="ml-2xs text-caption text-ink">Now</span> : null}
                  </th>
                  <td className="tour-heat-td tabular px-xs py-2xs text-right text-ink" style={tint(group.cells[i], groupPeak)}>
                    {cellText(group.cells[i], measure)}
                  </td>
                  <td className="tour-heat-td tabular px-xs py-2xs text-right text-ink" style={tint(whole[i], wholePeak)}>
                    {cellText(whole[i], measure)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

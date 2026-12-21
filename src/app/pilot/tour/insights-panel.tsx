"use client";

import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import { InsightsHeatmap, amountText } from "./insights-heatmap";
import type { TourPanelProps, TourRole, TourWine } from "./types";
import { LENSES, insightsModel, pct, plural, usd, windowState, type Group, type Lens, type Measure } from "./windows";

const DRILL_ID = "tour-insights-drill";
const MEASURES: { id: Measure; label: string }[] = [
  { id: "bottles", label: "Bottles" },
  { id: "value", label: "Value" },
];

type Stat = { label: string; value: string };

function finding(model: ReturnType<typeof insightsModel>, role: TourRole, currentYear: number) {
  const { pastBottles, pastValue, closing } = model;
  const closes = closing === 1 ? "closes" : "close";
  if (pastBottles > 0) {
    const are = pastBottles === 1 ? "is" : "are";
    const worth =
      role === "staff" ? "" : role === "collector" ? `, bought for ${usd.format(pastValue)},` : ` worth ${usd.format(pastValue)} at list price`;
    const more = closing > 0 ? `, and ${closing} more ${closes} by ${currentYear + 1}` : "";
    return `${plural(pastBottles, "bottle")}${worth} ${are} past the window${more}.`;
  }
  if (closing > 0) return `Nothing is past its window. ${plural(closing, "bottle")} ${closes} by ${currentYear + 1}.`;
  return `Nothing is past its window or closing before ${currentYear + 2}.`;
}

function headlineStats(model: ReturnType<typeof insightsModel>, wines: TourWine[], role: TourRole, currentYear: number): Stat[] {
  const stats: Stat[] = [{ label: "Sealed bottles", value: String(model.bottles) }];
  if (role === "collector") {
    stats.push({ label: "Paid", value: usd.format(model.value) });
    stats.push({ label: "Value", value: usd.format(wines.reduce((s, w) => s + w.bottles * w.price, 0)) });
  } else if (role !== "staff") {
    stats.push({ label: "Value at list price", value: usd.format(model.value) });
  }
  stats.push({ label: `In the window in ${currentYear}`, value: `${pct(model.ready, model.bottles)}%` });
  return stats;
}

function drillStats(group: Group, role: TourRole): Stat[] {
  const list = group.wines.reduce((s, w) => s + w.bottles * w.price, 0);
  const cost = group.wines.reduce((s, w) => s + w.bottles * w.cost, 0);
  const byGlass = `${group.wines.filter((w) => w.glass > 0).length} of ${group.wines.length}`;
  if (role === "collector") {
    return [
      { label: "Paid", value: usd.format(cost) },
      { label: "Value", value: usd.format(list) },
      { label: "Average paid", value: group.bottles > 0 ? usd.format(cost / group.bottles) : "None sealed" },
    ];
  }
  if (role === "staff") {
    return [
      { label: "Sealed bottles", value: String(group.bottles) },
      { label: "By the glass", value: byGlass },
    ];
  }
  return [
    { label: "Value at list price", value: usd.format(list) },
    { label: "By the glass", value: byGlass },
    { label: "Margin at list", value: list > 0 ? `${pct(list - cost, list)}%` : "No stock" },
  ];
}

function Stats({ stats, compact = false }: { stats: Stat[]; compact?: boolean }) {
  return (
    <dl
      className={cn(
        "grid gap-sm",
        compact
          ? "grid-cols-2 sm:grid-cols-3"
          : stats.length >= 4
            ? "grid-cols-2 lg:grid-cols-4"
            : stats.length === 3
              ? "grid-cols-2 sm:grid-cols-3"
              : "grid-cols-2",
      )}
    >
      {stats.map((s) => (
        <div
          key={s.label}
          className={cn(
            "min-w-0",
            compact
              ? "rounded-[16px] border border-rule/80 bg-surface-raised/85 px-sm py-xs"
              : "prism-card tour-bento rounded-[22px] p-md",
          )}
        >
          <dt className="text-[11px] font-semibold uppercase tracking-[0.12em] text-grey">{s.label}</dt>
          <dd
            className={cn(
              "tabular mt-xs font-semibold tracking-tight text-ink",
              compact ? "text-body-lg" : "text-[26px] leading-none sm:text-[30px]",
            )}
          >
            {s.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Segmented<T extends string>({ id, label, options, value, onChange }: {
  id: string;
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span id={id} className="text-[11px] font-semibold uppercase tracking-[0.12em] text-grey">{label}</span>
      <div
        role="group"
        aria-labelledby={id}
        className="prism-glass-track inline-flex flex-wrap gap-1 rounded-pill p-1"
      >
        {options.map((o) => {
          const active = value === o.id;
          return (
            <PressButton
              key={o.id}
              size="sm"
              aria-pressed={active}
              onClick={() => onChange(o.id)}
              className={cn(
                "min-h-10 rounded-pill px-3.5 py-1.5 transition-all",
                active ? "prism-tab-active font-semibold" : "prism-tab-idle font-medium",
              )}
            >
              {active && <span aria-hidden="true" className="prism-merlot-dot h-1.5 w-1.5 shrink-0 rounded-pill" />}
              {o.label}
            </PressButton>
          );
        })}
      </div>
    </div>
  );
}

export function InsightsPanel({ wines, role, currentYear, openWine, go, ask, propose }: TourPanelProps) {
  const [lens, setLens] = useState<Lens>("window");
  const [chosen, setChosen] = useState<Measure>("bottles");
  // The shown group is held by its id. It starts as the first group at mount and changes only
  // when the reader picks a group or a lens, so a reorder after a confirmed change never swaps it.
  const [shown, setShown] = useState<string | null>(
    () => insightsModel(wines, "window", "bottles", role === "collector", currentYear).groups[0]?.key ?? null,
  );

  const collector = role === "collector";
  const measure: Measure = role === "staff" ? "bottles" : chosen;
  const model = insightsModel(wines, lens, measure, collector, currentYear);
  const selected = model.groups.find((g) => g.key === shown) ?? model.groups[0];

  const head = (
    <header className="flex flex-col gap-2xs">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-grey">Insights</p>
      <h1 id="tour-insights-title" className="font-serif text-heading text-ink">Drinking windows</h1>
    </header>
  );

  if (wines.length === 0 || !selected) {
    return (
      <section className="flex flex-col gap-md" aria-labelledby="tour-insights-title">
        {head}
        <p className="text-body-sm text-ink-soft">There are no wines to read yet.</p>
      </section>
    );
  }

  const { years } = model;
  const future = selected.cells.map((amount, i) => ({ year: years[i], amount })).filter((c) => c.year >= currentYear);
  const best = future.reduce((m, c) => (c.amount > m.amount ? c : m), { year: currentYear, amount: 0 });
  const reading =
    best.amount > 0
      ? `The most stock is ready in ${best.year}, with ${amountText(best.amount, measure)} in the window.`
      : "Nothing here is still inside its window.";
  const first = selected.wines[0];
  const urgent = selected.wines.find((w) => w.bottles > 0 && w.from <= currentYear && w.until >= currentYear);
  const groupWord = LENSES.find((l) => l.id === lens)?.label.toLowerCase() ?? lens;

  return (
    <section className="flex flex-col gap-lg" aria-labelledby="tour-insights-title">
      <div className="flex flex-col gap-md">
        {head}
        <p className="max-w-[70ch] text-body-sm text-ink-soft">
          {finding(model, role, currentYear)} The table counts, for each year from {years[0]} to {years[years.length - 1]}, how much
          of the {collector ? "cellar" : "list"} is inside its drinking window. Pick a group to see the wines behind it.
        </p>
        <Stats stats={headlineStats(model, wines, role, currentYear)} />
      </div>

      <div className="flex flex-wrap items-end gap-md">
        <Segmented
          id="tour-insights-group"
          label="Group by"
          options={LENSES}
          value={lens}
          onChange={(next) => {
            setLens(next);
            setShown(insightsModel(wines, next, measure, collector, currentYear).groups[0]?.key ?? null);
          }}
        />
        {role === "staff" ? null : (
          <Segmented id="tour-insights-measure" label="Measure" options={MEASURES} value={chosen} onChange={setChosen} />
        )}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-lg lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="prism-card min-w-0 rounded-[24px] p-md sm:p-lg" aria-labelledby="tour-heat-title">
          <InsightsHeatmap
            groups={model.groups}
            years={years}
            currentYear={currentYear}
            measure={measure}
            selected={selected.key}
            controls={DRILL_ID}
            onPick={setShown}
          />
        </section>

        <section id={DRILL_ID} className="prism-card flex min-w-0 flex-col gap-md rounded-[24px] p-md sm:p-lg" aria-labelledby="tour-insights-drill-title">
          <div className="flex flex-col gap-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-grey">By {groupWord}</p>
            <h2 id="tour-insights-drill-title" className="font-serif text-[26px] leading-tight text-ink">{selected.label}</h2>
            <p className="text-body-sm text-ink-soft">
              {plural(selected.wines.length, "wine")}, {plural(selected.bottles, "sealed bottle")}. {reading}
            </p>
          </div>
          <Stats stats={drillStats(selected, role)} compact />

          <ul aria-label={`Wines in ${selected.label}`} className="flex flex-col gap-1">
            {selected.wines.map((w) => {
              const past = w.until < currentYear;
              return (
                <li key={w.id}>
                  <button
                    type="button"
                    onClick={() => openWine(w.id)}
                    className="focus-ring flex min-h-11 w-full flex-col gap-2xs rounded-[14px] border border-transparent px-sm py-xs text-left transition-colors hover:border-rule hover:bg-surface-raised"
                  >
                    <span className="flex w-full items-start justify-between gap-sm">
                      <span className="flex min-w-0 flex-col">
                        <span className="text-body font-medium text-ink">{w.name} <span className="tabular text-grey">{w.vintage}</span></span>
                        <span className="text-caption text-grey">{w.producer} · bin {w.bin}</span>
                        <span className="tabular text-caption text-grey">Window {w.from} to {w.until}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end">
                        <span className="tabular text-body-sm font-semibold text-ink">{plural(w.bottles, "bottle")}</span>
                        <span className={past ? "text-caption font-medium text-risk-ink" : "text-caption text-grey"}>{windowState(w, currentYear)}</span>
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="mt-auto flex flex-wrap gap-xs pt-xs">
            <PressButton size="sm" tone="primary" onClick={() => ask(`What food suits the ${first.name} ${first.vintage}?`)} className="prism-merlot-btn px-4">
              Ask what to eat with it
            </PressButton>
            {collector && urgent ? (
              <PressButton
                size="sm"
                aria-label={`Drink the first to close: log one bottle of ${urgent.name} ${urgent.vintage}`}
                onClick={() => propose(urgent.id, "drink", 1)}
                className="prism-glass-btn font-medium"
              >
                Drink the first to close
              </PressButton>
            ) : null}
            <PressButton size="sm" onClick={() => go("cellar")} className="prism-glass-btn font-medium">
              Open the cellar
            </PressButton>
          </div>
        </section>
      </div>
    </section>
  );
}

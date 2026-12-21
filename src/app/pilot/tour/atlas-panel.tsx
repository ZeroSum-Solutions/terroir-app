"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Compass, MessageCircleQuestion, Wine as WineIcon } from "lucide-react";
import { StatusChip, type WaxTone } from "@/components/status-chip";
import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import { RACK_BINS, RACK_COLUMNS, RACK_ROWS } from "./sample-cellar";
import type { TourColour, TourPanelProps, TourRole, TourWine } from "./types";
import { plural, usd, windowState } from "./windows";

/** Colour is written out in every bin; nothing here is carried by colour alone. */
const COLOUR: Record<TourColour, { label: string; short: string }> = {
  red: { label: "Red", short: "Red" },
  white: { label: "White", short: "Wht" },
  rose: { label: "Rosé", short: "Rosé" },
  sparkling: { label: "Sparkling", short: "Spk" },
};
const RACK_TRACKS = "grid-cols-[1rem_repeat(5,minmax(2.75rem,1fr))]";

function windowTone(wine: TourWine, currentYear: number): WaxTone {
  if (wine.until < currentYear) return "attention";
  if (wine.from > currentYear) return "neutral";
  return "optimal";
}

/** Money each role may see: staff none, collectors paid and value, venues cost, list and glass. */
export function moneyFacts(wine: TourWine, role: TourRole): { label: string; value: string }[] {
  if (role === "staff") return [];
  if (role === "collector") {
    return [
      { label: "Paid", value: usd.format(wine.cost) },
      { label: "Value", value: usd.format(wine.price) },
    ];
  }
  return [
    { label: "Cost", value: usd.format(wine.cost) },
    { label: "List", value: usd.format(wine.price) },
    { label: "Glass", value: wine.glass > 0 ? usd.format(wine.glass) : "Not by the glass" },
  ];
}

export function AtlasPanel({ wines, role, currentYear, openWine, ask, propose }: TourPanelProps) {
  const id = useId();
  const byBin = useMemo(() => new Map(wines.map((wine) => [wine.bin.toUpperCase(), wine])), [wines]);
  const countries = useMemo(() => {
    const counts = new Map<string, number>();
    for (const wine of wines) counts.set(wine.country, (counts.get(wine.country) ?? 0) + wine.bottles);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [wines]);

  const [selected, setSelected] = useState(() => RACK_BINS.find((bin) => byBin.has(bin)) ?? RACK_BINS[0]);
  const [country, setCountry] = useState<string | null>(null);
  const cells = useRef<(HTMLButtonElement | null)[]>([]);

  const wine = byBin.get(selected);
  const totalBottles = wines.reduce((sum, item) => sum + item.bottles, 0);
  const shownBottles = wines
    .filter((item) => !country || item.country === country)
    .reduce((sum, item) => sum + item.bottles, 0);

  function chooseCountry(next: string | null) {
    setCountry(next);
    if (!next) return;
    const hit = RACK_BINS.find((bin) => byBin.get(bin)?.country === next);
    if (hit) setSelected(hit);
  }

  function onKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const width = RACK_COLUMNS.length;
    const row = Math.floor(index / width);
    const column = index % width;
    let next = -1;
    if (event.key === "ArrowRight") next = row * width + Math.min(column + 1, width - 1);
    else if (event.key === "ArrowLeft") next = row * width + Math.max(column - 1, 0);
    else if (event.key === "ArrowDown") next = Math.min(row + 1, RACK_ROWS.length - 1) * width + column;
    else if (event.key === "ArrowUp") next = Math.max(row - 1, 0) * width + column;
    else if (event.key === "Home") next = event.ctrlKey ? 0 : row * width;
    else if (event.key === "End") next = event.ctrlKey ? RACK_BINS.length - 1 : row * width + width - 1;
    if (next < 0) return;
    event.preventDefault();
    setSelected(RACK_BINS[next]);
    cells.current[next]?.focus();
  }

  const money = wine ? moneyFacts(wine, role) : [];
  const shown = country ? `${plural(shownBottles, "bottle")} from ${country}` : "All countries shown";

  return (
    <section className="flex flex-col gap-lg" aria-labelledby={`${id}-title`}>
      <header className="flex flex-col gap-2xs">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-grey">Atlas</p>
        <h1 id={`${id}-title`} className="font-serif text-heading text-ink">Your cellar, bin by bin</h1>
        <p className="text-body text-ink-soft">
          {plural(totalBottles, "bottle")} across {plural(wines.length, "bin")}. Choose a bin to see what rests there.
        </p>
      </header>

      <div role="group" aria-label="Browse by country" className="flex flex-wrap items-center gap-xs">
        <span aria-hidden="true" className="prism-glass-btn inline-flex h-10 w-10 items-center justify-center rounded-pill text-grey">
          <Compass size={16} />
        </span>
        <PressButton
          size="sm"
          aria-pressed={country === null}
          onClick={() => chooseCountry(null)}
          className={cn(
            "transition-all",
            country === null ? "prism-merlot-btn font-semibold" : "prism-glass-btn font-medium",
          )}
        >
          All countries
        </PressButton>
        {countries.map(([name, bottles]) => {
          const active = country === name;
          return (
            <PressButton
              key={name}
              size="sm"
              aria-pressed={active}
              aria-label={`${name}, ${plural(bottles, "bottle")}`}
              onClick={() => chooseCountry(active ? null : name)}
              className={cn(
                "inline-flex items-center gap-xs transition-all",
                active ? "prism-merlot-btn font-semibold" : "prism-glass-btn font-medium",
              )}
            >
              {name}
              <span className={cn("tabular rounded-pill px-1.5 py-0.5 text-[11px] font-semibold", active ? "bg-white/20 text-white" : "bg-surface-sunken text-grey")}>
                {bottles}
              </span>
            </PressButton>
          );
        })}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-lg lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="prism-card flex min-w-0 flex-col gap-md rounded-[24px] p-md sm:p-lg">
          <div className="flex flex-wrap items-center justify-between gap-xs">
            <h2 id={`${id}-rack`} className="font-serif text-heading-sm text-ink">Rack</h2>
            <p className="rounded-pill bg-surface-sunken px-sm py-1 text-caption font-medium text-ink-soft">{shown}</p>
          </div>
          {/* Bins never shrink below a 44px target. Five columns fit a 320px phone; if a wider
              rack ever does not, only this scroller moves sideways. The padding keeps focus rings inside. */}
          <div className="-m-3xs flex flex-col gap-sm overflow-x-auto p-3xs">
            <div className={cn("grid gap-xs font-mono text-micro font-semibold text-grey", RACK_TRACKS)} aria-hidden="true">
              <span />
              {RACK_COLUMNS.map((column) => <span key={column} className="text-center">{column}</span>)}
            </div>
            <div role="grid" aria-labelledby={`${id}-rack`} aria-describedby={`${id}-keys`} className="flex flex-col gap-xs">
              {RACK_ROWS.map((row, rowIndex) => (
                <div key={row} role="row" aria-label={`Row ${row}`}
                  className={cn("grid items-stretch gap-xs", RACK_TRACKS)}>
                  <span aria-hidden="true" className="self-center font-mono text-micro font-semibold text-grey">{row}</span>
                  {RACK_COLUMNS.map((column, columnIndex) => {
                    const index = rowIndex * RACK_COLUMNS.length + columnIndex;
                    const bin = RACK_BINS[index];
                    const item = byBin.get(bin);
                    const isSelected = bin === selected;
                    const dim = Boolean(country) && item?.country !== country;
                    const label = item
                      ? `Bin ${bin}, ${item.name} ${item.vintage}, ${COLOUR[item.colour].label.toLowerCase()}, ${plural(item.bottles, "bottle")}${dim ? `, not from ${country}` : ""}`
                      : `Bin ${bin}, empty`;
                    return (
                      <div key={bin} role="gridcell" aria-selected={isSelected} className="min-w-0">
                        <button
                          ref={(element) => {
                            cells.current[index] = element;
                          }}
                          type="button"
                          aria-label={label}
                          tabIndex={isSelected ? 0 : -1}
                          data-dim={dim || undefined}
                          onClick={() => setSelected(bin)}
                          onKeyDown={(event) => onKey(event, index)}
                          className={cn(
                            "focus-ring tour-bento tour-bento-lift flex min-h-16 w-full min-w-11 flex-col items-center justify-center gap-0.5 rounded-[14px] border px-0 py-xs",
                            isSelected
                              ? "prism-bin-active"
                              : item
                                ? "border-rule bg-surface-raised text-ink hover:border-rule-strong hover:bg-surface hover:shadow-sm"
                                : "border-rule bg-surface-sunken text-grey hover:border-rule-strong",
                            // Bins outside the chosen country stay readable: a dashed edge and a plain
                            // surface mark them, never faded text.
                            dim && !isSelected && "border-dashed border-rule-strong bg-surface",
                          )}
                        >
                          {item ? (
                            <>
                              <span aria-hidden="true" className={cn("tabular text-body font-semibold leading-none", isSelected ? "text-white" : "text-ink")}>
                                {item.bottles}
                              </span>
                              <span aria-hidden="true" className={cn("text-[11px] font-medium uppercase tracking-[0.06em]", isSelected ? "text-white" : "text-grey")}>
                                {COLOUR[item.colour].short}
                              </span>
                            </>
                          ) : (
                            <span aria-hidden="true" className={cn("text-[11px]", isSelected ? "text-white" : "text-grey")}>Empty</span>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <p id={`${id}-keys`} className="text-caption text-grey">Arrow keys move between bins. Home and End jump to the row ends.</p>
          <p className="text-caption text-ink-soft">
            Each bin shows its sealed bottles and colour:{" "}
            {(Object.keys(COLOUR) as TourColour[])
              .map((key) => (COLOUR[key].short === COLOUR[key].label ? COLOUR[key].label : `${COLOUR[key].short} ${COLOUR[key].label.toLowerCase()}`))
              .join(", ")}
            .
          </p>
        </div>

        <article className="prism-card flex min-w-0 flex-col gap-md rounded-[24px] p-md sm:p-lg" aria-labelledby={`${id}-detail`}>
          {wine ? (
            <>
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-grey">
                  Bin {selected} · {wine.region}, {wine.country}
                </p>
                <h2 id={`${id}-detail`} className="font-serif text-[26px] leading-tight text-ink">{wine.name}</h2>
                <p className="text-body-sm text-ink-soft">
                  {wine.producer} · {wine.vintage} · {wine.grape} · {COLOUR[wine.colour].label}
                </p>
              </div>
              <dl className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-xs sm:grid-cols-[repeat(3,minmax(0,1fr))]">
                <div className="rounded-[16px] border border-rule/80 bg-surface-raised px-sm py-xs">
                  <dt className="text-[11px] font-semibold uppercase tracking-[0.12em] text-grey">Sealed</dt>
                  <dd className="tabular mt-0.5 text-body-lg font-semibold text-ink">{wine.bottles}</dd>
                </div>
                <div className="rounded-[16px] border border-rule/80 bg-surface-raised px-sm py-xs">
                  <dt className="text-[11px] font-semibold uppercase tracking-[0.12em] text-grey">Window</dt>
                  <dd className="tabular mt-0.5 text-body-lg font-semibold text-ink">{wine.from}–{wine.until}</dd>
                </div>
                {money.map((fact) => (
                  <div key={fact.label} className="rounded-[16px] border border-rule/80 bg-surface-raised px-sm py-xs">
                    <dt className="text-[11px] font-semibold uppercase tracking-[0.12em] text-grey">{fact.label}</dt>
                    <dd className="tabular mt-0.5 text-body-lg font-semibold text-ink">{fact.value}</dd>
                  </div>
                ))}
              </dl>
              <div><StatusChip tone={windowTone(wine, currentYear)}>{windowState(wine, currentYear)}</StatusChip></div>
              {wine.note ? <p className="text-body text-ink">{wine.note}</p> : null}
              {wine.pairing ? (
                <p className="rounded-[16px] bg-surface-raised px-md py-sm text-body-sm text-ink-soft">
                  Pairs with {wine.pairing.toLowerCase()}
                </p>
              ) : null}
              <div className="mt-auto flex flex-wrap gap-xs pt-xs">
                <PressButton size="sm" tone="primary" onClick={() => openWine(wine.id)} className="prism-merlot-btn inline-flex items-center gap-xs px-4">
                  <WineIcon size={16} aria-hidden="true" />
                  Open details
                </PressButton>
                {role === "collector" && wine.bottles > 0 ? (
                  <PressButton size="sm" onClick={() => propose(wine.id, "drink", 1)} className="prism-glass-btn font-medium">
                    Drink one
                  </PressButton>
                ) : null}
                <PressButton
                  size="sm"
                  onClick={() => ask(`What food suits the ${wine.name} ${wine.vintage}?`)}
                  className="prism-glass-btn inline-flex items-center gap-xs font-medium"
                >
                  <MessageCircleQuestion size={16} aria-hidden="true" />
                  Ask
                </PressButton>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col justify-center gap-xs py-lg">
              <h2 id={`${id}-detail`} className="font-serif text-subheading text-ink">Bin {selected} is empty</h2>
              <p className="text-body text-grey">Room for a new arrival. Choose a filled bin to see its bottle.</p>
            </div>
          )}
        </article>
      </div>
    </section>
  );
}

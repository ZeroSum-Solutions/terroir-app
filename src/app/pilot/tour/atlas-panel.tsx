"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Globe2, MessageCircle, Wine as WineIcon } from "lucide-react";
import { StatusChip, type WaxTone } from "@/components/status-chip";
import { CapsuleThumb } from "@/components/terroir-ui/capsule-thumb";
import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import type { TourColour, TourPanelProps, TourRole, TourWine } from "./types";
import { useKeyedAnnouncement } from "./use-keyed-announcement";
import { plural, usd, windowState } from "./windows";

export const RACK_ROWS = ["A", "B", "C"] as const;
export const RACK_COLUMNS = ["01", "02", "03", "04", "05", "06"] as const;
export const RACK_BINS = RACK_ROWS.flatMap((row) => RACK_COLUMNS.map((column) => `${row}${column}`));

const COLOUR: Record<TourColour, { label: string; short: string; band: string }> = {
  red: { label: "Red", short: "Red", band: "bg-primary" },
  white: { label: "White", short: "Wht", band: "bg-lit" },
  rose: { label: "Rosé", short: "Rosé", band: "bg-risk-wash border border-risk-ink" },
  sparkling: { label: "Sparkling", short: "Spk", band: "bg-hold" },
};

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
  const shown = country ? `${plural(shownBottles, "bottle")} from ${country}` : "Bottle ends face out";
  // Announced when the reader picks a country; a confirmed drink is announced by its receipt.
  const announced = useKeyedAnnouncement(country ?? "", shown);

  return (
    <section className="flex flex-col gap-lg" aria-labelledby={`${id}-title`}>
      <header className="flex flex-col gap-2xs">
        <p className="text-caption font-medium uppercase tracking-[0.18em] text-grey">Atlas</p>
        <h1 id={`${id}-title`} className="font-serif text-heading text-ink">Your cellar, bin by bin</h1>
        <p className="text-body text-ink-soft">
          {plural(totalBottles, "bottle")} across {plural(wines.length, "bin")}. Choose a bin to see what rests there.
        </p>
      </header>

      <div role="group" aria-label="Browse by country" className="flex flex-wrap items-center gap-xs">
        <Globe2 size={18} aria-hidden="true" className="text-grey" />
        <PressButton aria-pressed={country === null} onClick={() => chooseCountry(null)}
          className={cn(country === null && "border-primary bg-surface-raised")}>
          All countries
        </PressButton>
        {countries.map(([name, bottles]) => (
          <PressButton key={name} aria-pressed={country === name} aria-label={`${name}, ${plural(bottles, "bottle")}`}
            onClick={() => chooseCountry(country === name ? null : name)}
            className={cn("inline-flex items-center gap-2xs", country === name && "border-primary bg-surface-raised")}>
            {name}
            <span className="tabular text-ledger text-grey">{bottles}</span>
          </PressButton>
        ))}
      </div>

      <div className="grid gap-lg lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="card-surface flex flex-col gap-sm rounded-card p-sm sm:p-md">
          <div className="flex flex-wrap items-baseline justify-between gap-xs">
            <h2 id={`${id}-rack`} className="font-serif text-heading-sm text-ink">Rack</h2>
            <p className="text-ledger text-grey">{shown}</p>
            <p className="sr-only" aria-live="polite">{announced}</p>
          </div>
          {/* Bins never shrink below a 44px target: on the narrowest phones the rack scrolls sideways
              instead. The padding keeps each bin's focus ring inside the scroller. */}
          <div className="-m-3xs flex flex-col gap-sm overflow-x-auto p-3xs">
            <div className="grid grid-cols-[1rem_repeat(6,minmax(2.75rem,1fr))] gap-2xs font-mono text-micro text-grey" aria-hidden="true">
              <span />
              {RACK_COLUMNS.map((column) => <span key={column} className="text-center">{column}</span>)}
            </div>
            <div role="grid" aria-labelledby={`${id}-rack`} aria-describedby={`${id}-keys`} className="flex flex-col gap-2xs">
              {RACK_ROWS.map((row, rowIndex) => (
                <div key={row} role="row" aria-label={`Row ${row}`}
                  className="grid grid-cols-[1rem_repeat(6,minmax(2.75rem,1fr))] items-stretch gap-2xs">
                  <span aria-hidden="true" className="self-center font-mono text-micro text-grey">{row}</span>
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
                            "focus-ring flex min-h-14 w-full min-w-11 flex-col items-center justify-center gap-2xs rounded-md border px-0 py-2xs",
                            isSelected ? "border-primary bg-surface-raised" : "border-rule bg-surface-sunken hover:bg-surface-raised",
                            // Bins outside the chosen country stay readable: a dashed edge and a faded
                            // colour band mark them, never faded text.
                            dim && !isSelected && "border-dashed border-rule-strong bg-surface",
                          )}
                        >
                          {item ? (
                            <>
                              <span aria-hidden="true" className={cn("h-1.5 w-6 rounded-pill", COLOUR[item.colour].band, dim && "opacity-40")} />
                              <span aria-hidden="true" className="tabular text-ledger text-ink">{item.bottles}</span>
                              <span aria-hidden="true" className="text-micro text-grey">{COLOUR[item.colour].short}</span>
                            </>
                          ) : (
                            <span aria-hidden="true" className="text-micro text-grey">Empty</span>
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
          <ul aria-label="Legend" className="flex flex-wrap gap-x-md gap-y-2xs text-caption text-ink-soft">
            {(Object.keys(COLOUR) as TourColour[]).map((key) => (
              <li key={key} className="inline-flex items-center gap-2xs">
                <span aria-hidden="true" className={cn("h-1.5 w-4 rounded-pill", COLOUR[key].band)} />
                {COLOUR[key].short === COLOUR[key].label ? COLOUR[key].label : `${COLOUR[key].short}, ${COLOUR[key].label.toLowerCase()}`}
              </li>
            ))}
          </ul>
        </div>

        <article className="card-surface flex flex-col gap-sm rounded-card p-md" aria-labelledby={`${id}-detail`}>
          {wine ? (
            <>
              <div className="flex items-start gap-md">
                <CapsuleThumb label={wine.name} />
                <div className="flex min-w-0 flex-col gap-2xs">
                  <p className="text-caption font-medium uppercase tracking-[0.18em] text-grey">
                    Bin {selected} · {wine.region}, {wine.country}
                  </p>
                  <h2 id={`${id}-detail`} className="font-serif text-subheading text-ink">{wine.name}</h2>
                  <p className="text-body-sm text-ink-soft">
                    {wine.producer} · {wine.vintage} · {wine.grape} · {COLOUR[wine.colour].label}
                  </p>
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-xs sm:grid-cols-3">
                <div><dt className="text-caption text-grey">Sealed</dt><dd className="tabular text-body text-ink">{wine.bottles}</dd></div>
                <div><dt className="text-caption text-grey">Window</dt><dd className="tabular text-body text-ink">{wine.from}–{wine.until}</dd></div>
                {money.map((fact) => (
                  <div key={fact.label}><dt className="text-caption text-grey">{fact.label}</dt><dd className="tabular text-body text-ink">{fact.value}</dd></div>
                ))}
              </dl>
              <div><StatusChip tone={windowTone(wine, currentYear)}>{windowState(wine, currentYear)}</StatusChip></div>
              {wine.note ? <p className="text-body text-ink">{wine.note}</p> : null}
              {wine.pairing ? <p className="text-body-sm text-grey">Pairs with {wine.pairing.toLowerCase()}</p> : null}
              <div className="flex flex-wrap gap-xs">
                <PressButton tone="primary" onClick={() => openWine(wine.id)} className="inline-flex items-center gap-xs">
                  <WineIcon size={18} aria-hidden="true" />
                  Open details
                </PressButton>
                {role === "collector" && wine.bottles > 0 ? (
                  <PressButton onClick={() => propose(wine.id, "drink", 1)}>Drink one</PressButton>
                ) : null}
                <PressButton onClick={() => ask(`What should I serve with the ${wine.name} ${wine.vintage}?`)}
                  className="inline-flex items-center gap-xs">
                  <MessageCircle size={18} aria-hidden="true" />
                  Ask
                </PressButton>
              </div>
            </>
          ) : (
            <>
              <h2 id={`${id}-detail`} className="font-serif text-subheading text-ink">Bin {selected} is empty</h2>
              <p className="text-body text-grey">Room for a new arrival. Choose a filled bin to see its bottle.</p>
            </>
          )}
        </article>
      </div>
    </section>
  );
}

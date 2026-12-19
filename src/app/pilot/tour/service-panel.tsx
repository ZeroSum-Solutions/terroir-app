"use client";

import { useId, useRef, useState } from "react";
import { LayoutGrid, Search, X } from "lucide-react";
import { CapsuleThumb } from "@/components/terroir-ui/capsule-thumb";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { ServicePanelProps, TourRole, TourWine } from "./types";
import { useKeyedAnnouncement } from "./use-keyed-announcement";
import { plural, usd } from "./windows";

export const POUR_SIZES = [75, 125, 150] as const;
const BOTTLE_ML = 750;

function fold(text: string) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function matches(wine: TourWine, query: string) {
  const { name, producer, vintage, grape, region, country, colour, bin } = wine;
  const hay = fold(`${name} ${producer} ${vintage} ${grape} ${region} ${country} ${colour} bin ${bin}`);
  return query.split(/\s+/).every((term) => hay.includes(term));
}

/** Money a role may see on a by-the-glass card. Staff never see cost. */
function moneyLine(wine: TourWine, role: TourRole) {
  const glass = `${usd.format(wine.glass)} a glass`;
  if (role === "staff") return `${glass} · ${usd.format(wine.price)} a bottle`;
  if (role === "collector") return `Paid ${usd.format(wine.cost)} · value ${usd.format(wine.price)}`;
  return `${glass} · list ${usd.format(wine.price)} · cost ${usd.format(wine.cost)}`;
}

type GlassCardProps = Pick<ServicePanelProps, "propose" | "openWine" | "role"> & {
  wine: TourWine;
  size: number;
};

function GlassCard({ wine, size, role, propose, openWine }: GlassCardProps) {
  const reasonId = useId();
  const { id, name, vintage, grape, bin, bottles, remaining } = wine;
  const label = `${name} ${vintage}`;
  const isOpen = remaining > 0;
  const pours = Math.floor(remaining / size);
  const canPour = remaining >= size;
  const canOpen = !isOpen && bottles > 0;
  const reason = !isOpen
    ? bottles > 0
      ? "No bottle open. Open one to pour."
      : "No bottle open and none sealed."
    : `Only ${remaining} ml left, less than a ${size} ml pour.`;
  const share = Math.min(100, Math.round((remaining / BOTTLE_ML) * 100));

  return (
    <li className="card-surface flex flex-col gap-sm rounded-card p-md">
      <div className="flex items-start gap-sm">
        <CapsuleThumb label={label} />
        <div className="min-w-0 flex-1">
          <h2 className="font-serif text-subheading text-ink">{name}</h2>
          <p className="text-body-sm text-ink-soft">
            {grape} · {vintage} · bin {bin}
          </p>
          <p className="tabular text-caption text-grey">{moneyLine(wine, role)}</p>
        </div>
      </div>

      <div className="flex flex-col gap-2xs">
        <div
          role="meter"
          aria-label={`Open bottle of ${label}`}
          aria-valuemin={0}
          aria-valuemax={BOTTLE_ML}
          aria-valuenow={remaining}
          aria-valuetext={isOpen ? `${remaining} ml left` : "No bottle open"}
          className="h-2 overflow-hidden rounded-pill bg-surface-sunken"
        >
          <div className="h-full rounded-pill bg-accent" style={{ width: `${share}%` }} />
        </div>
        <p className="tabular text-body-sm text-ink">
          {isOpen
            ? `${remaining} of ${BOTTLE_ML} ml left · ${pours ? plural(pours, "full pour") : "partial pour"}`
            : bottles > 0
              ? `No bottle open · ${plural(bottles, "sealed bottle")}`
              : "Out of stock"}
        </p>
      </div>

      <div className="flex flex-wrap gap-xs">
        {canOpen ? (
          <PressButton tone="primary" onClick={() => propose(id, "open", 1)}>
            Open a bottle<span className="sr-only">, {label}</span>
          </PressButton>
        ) : (
          <PressButton
            tone="primary"
            disabled={!canPour}
            aria-describedby={canPour ? undefined : reasonId}
            onClick={() => propose(id, "pour", size)}
          >
            Pour {size} ml<span className="sr-only">, {label}</span>
          </PressButton>
        )}
        {isOpen ? (
          <PressButton onClick={() => propose(id, "pour", remaining)}>
            Finish<span className="sr-only"> the last {remaining} ml of {label}</span>
          </PressButton>
        ) : null}
        <PressButton onClick={() => openWine(id)}>
          Details<span className="sr-only"> for {label}</span>
        </PressButton>
      </div>
      {canPour ? null : (
        <p id={reasonId} className="text-caption text-grey">
          {reason}
        </p>
      )}
    </li>
  );
}

export function ServicePanel({ wines, role, openWine, go, propose, size, setSize }: ServicePanelProps) {
  const searchId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const list = wines.filter((wine) => wine.glass > 0);
  const open = list.filter((wine) => wine.remaining > 0);
  // Open bottles lead. Their places are kept through pours and opens so cards do not jump.
  const [initiallyOpen] = useState(() => new Set(open.map((wine) => wine.id)));
  const pours = open.reduce((total, wine) => total + Math.floor(wine.remaining / size), 0);
  // Announced when the pour size changes; a confirmed pour is announced by its receipt.
  const announced = useKeyedAnnouncement(String(size),
    `${plural(open.length, "open bottle")} · ${plural(pours, "full pour")} of ${size} ml available`);
  const search = fold(query);
  const results = list
    .filter((wine) => !search || matches(wine, search))
    .sort((a, b) => Number(initiallyOpen.has(b.id)) - Number(initiallyOpen.has(a.id)));

  function clearSearch() {
    setQuery("");
    input.current?.focus();
  }

  return (
    <section aria-labelledby={`${searchId}-title`} className="flex min-w-0 flex-col gap-lg">
      <header className="flex flex-col gap-sm">
        <h1 id={`${searchId}-title`} className="font-serif text-heading text-ink">
          Floor service
        </h1>
        <p className="tabular text-body text-ink-soft">
          <strong className="text-ink">{plural(open.length, "open bottle")}</strong> ·{" "}
          {plural(pours, "full pour")} of {size} ml available
        </p>
        <div role="group" aria-label="Pour size" className="grid grid-cols-3 gap-xs">
          {POUR_SIZES.map((ml) => (
            <PressButton
              key={ml}
              aria-pressed={size === ml}
              tone={size === ml ? "primary" : "secondary"}
              onClick={() => setSize(ml)}
            >
              {ml} ml
            </PressButton>
          ))}
        </div>
      </header>

      <div className="flex flex-col gap-xs sm:flex-row sm:items-end">
        <div className="flex min-w-0 flex-1 flex-col gap-2xs">
          <label htmlFor={searchId} className="text-caption font-medium uppercase tracking-[0.18em] text-grey">
            Search wines by the glass
          </label>
          <div className="focus-ring flex min-h-11 items-center gap-xs rounded-pill border border-edge bg-surface px-sm">
            <Search size={18} aria-hidden="true" className="shrink-0 text-grey" />
            <input
              id={searchId}
              ref={input}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Wine, grape or bin"
              autoComplete="off"
              className="min-h-11 min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-grey"
            />
            {query ? (
              <button
                type="button"
                onClick={clearSearch}
                className="focus-ring inline-flex min-h-11 min-w-11 items-center justify-center rounded-pill text-ink-soft"
              >
                <X size={18} aria-hidden="true" />
                <span className="sr-only">Clear search</span>
              </button>
            ) : null}
          </div>
        </div>
        <PressButton onClick={() => go("cellar")} className="inline-flex items-center justify-center gap-xs">
          <LayoutGrid size={18} aria-hidden="true" /> Cellar
        </PressButton>
      </div>

      <p role="status" className="text-body-sm text-grey">
        {plural(results.length, "wine")} by the glass
      </p>
      {results.length ? (
        <ul className="grid gap-md sm:grid-cols-2" aria-label="Wines by the glass">
          {results.map((wine) => (
            <GlassCard
              key={wine.id}
              wine={wine}
              size={size}
              role={role}
              propose={propose}
              openWine={openWine}
            />
          ))}
        </ul>
      ) : (
        <div className="card-surface flex flex-col items-start gap-sm rounded-card p-md">
          <p className="text-body text-ink-soft">
            {search ? "No matching wines by the glass." : "No wines listed by the glass."}
          </p>
          {search ? <PressButton onClick={clearSearch}>Show all wines</PressButton> : null}
        </div>
      )}
      <p role="status" aria-atomic="true" className="sr-only">{announced}</p>
    </section>
  );
}

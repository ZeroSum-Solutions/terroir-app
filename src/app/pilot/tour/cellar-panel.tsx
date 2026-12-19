"use client";

import { useId, useRef, useState } from "react";
import { ChevronRight, ClipboardCheck, Search, Wine as Glass } from "lucide-react";
import { Field } from "@/components/field";
import { StatusChip, type WaxTone } from "@/components/status-chip";
import { CapsuleThumb } from "@/components/terroir-ui/capsule-thumb";
import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import type { TourColour, TourPanelProps, TourWine } from "./types";
import { useKeyedAnnouncement } from "./use-keyed-announcement";
import { plural, usd } from "./windows";

/** Sealed bottles at or below this count are flagged for venue roles. */
export const LOW_STOCK = 2;

export const COLOUR_NAME: Record<TourColour, string> = {
  red: "Red",
  white: "White",
  rose: "Rosé",
  sparkling: "Sparkling",
};

export type Phase = "hold" | "ready" | "past";

export function phaseOf(wine: TourWine, currentYear: number): Phase {
  if (currentYear < wine.from) return "hold";
  if (currentYear > wine.until) return "past";
  return "ready";
}

/** Ready is the quiet good state; a closed window asks for action. */
export const PHASE_TONE: Record<Phase, WaxTone> = { ready: "optimal", hold: "neutral", past: "attention" };
const PHASE_LABEL: Record<Phase, string> = { ready: "Ready", hold: "Hold", past: "Past window" };

const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const isLow = (wine: TourWine) => wine.bottles <= LOW_STOCK;

type Sort = { id: string; label: string; compare: (a: TourWine, b: TourWine) => number };
const SORTS: Sort[] = [
  { id: "name", label: "Wine A to Z", compare: (a, b) => a.name.localeCompare(b.name, "en") },
  { id: "until", label: "Window end", compare: (a, b) => a.until - b.until || a.id.localeCompare(b.id) },
  { id: "oldest", label: "Oldest first", compare: (a, b) => a.vintage - b.vintage || a.id.localeCompare(b.id) },
  { id: "newest", label: "Newest first", compare: (a, b) => b.vintage - a.vintage || a.id.localeCompare(b.id) },
  { id: "bin", label: "Bin order", compare: (a, b) => a.bin.localeCompare(b.bin, "en", { numeric: true }) },
  { id: "fewest", label: "Fewest first", compare: (a, b) => a.bottles - b.bottles || a.id.localeCompare(b.id) },
  { id: "most", label: "Most first", compare: (a, b) => b.bottles - a.bottles || a.id.localeCompare(b.id) },
];
const sortById = (id: string) => SORTS.find((sort) => sort.id === id) ?? SORTS[0];

type Filter = { label: string; test: (wine: TourWine, currentYear: number) => boolean };
const ALL: Filter = { label: "All", test: () => true };
const COLLECTOR_FILTERS: Filter[] = [
  ALL,
  { label: "Ready", test: (w, y) => phaseOf(w, y) === "ready" },
  { label: "Hold", test: (w, y) => phaseOf(w, y) === "hold" },
  { label: "Past window", test: (w, y) => phaseOf(w, y) === "past" },
];
const VENUE_FILTERS: Filter[] = [
  ALL,
  { label: "Low stock", test: isLow },
  { label: "Open", test: (w) => w.remaining > 0 },
  { label: "By the glass", test: (w) => w.glass > 0 },
];

function searchIndex(wine: TourWine) {
  return fold(
    [wine.name, wine.producer, wine.vintage, wine.region, wine.country, wine.grape,
      COLOUR_NAME[wine.colour], "bin", wine.bin].join(" "),
  );
}

/** The collector's first ready wine that closes soonest. */
export function drinkFirst(wines: TourWine[], currentYear: number): TourWine | undefined {
  return wines
    .filter((wine) => wine.bottles > 0 && phaseOf(wine, currentYear) === "ready")
    .sort((a, b) => a.until - b.until || a.id.localeCompare(b.id))[0];
}

function DrinkFirst({ wine, currentYear, openWine, propose }: {
  wine: TourWine;
  currentYear: number;
  openWine: TourPanelProps["openWine"];
  propose: TourPanelProps["propose"];
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="card-surface rounded-card p-md md:p-lg">
      <div className="flex flex-wrap items-center gap-xs">
        <p className="text-caption font-medium uppercase text-grey">Drink first</p>
        <StatusChip tone={wine.until === currentYear ? "attention" : "optimal"}>
          {wine.until === currentYear ? "Best by year end" : `Best through ${wine.until}`}
        </StatusChip>
      </div>
      <div className="mt-sm flex items-start gap-md">
        <CapsuleThumb label={COLOUR_NAME[wine.colour]} />
        <div className="min-w-0">
          <h2 id={headingId} className="font-serif text-heading-sm text-ink">
            {wine.name} <span className="tabular text-ink-soft">{wine.vintage}</span>
          </h2>
          <p className="text-body-sm text-ink-soft">{wine.producer} · {wine.region}</p>
        </div>
      </div>
      <p className="mt-sm text-body text-ink">{wine.note}</p>
      <p className="mt-xs text-ledger text-grey tabular">
        Bin {wine.bin} · {plural(wine.bottles, "bottle")}
      </p>
      <div className="mt-md flex flex-wrap gap-xs">
        <PressButton tone="primary" aria-haspopup="dialog" onClick={() => propose(wine.id, "drink", 1)}
          className="inline-flex items-center gap-xs">
          <Glass size={18} aria-hidden="true" />
          Drink one
        </PressButton>
        <PressButton aria-haspopup="dialog" onClick={() => openWine(wine.id)}>Details</PressButton>
      </div>
    </section>
  );
}

function stockChip(wine: TourWine): { tone: WaxTone; label: string } {
  if (wine.bottles > 0) return { tone: "attention", label: "Low stock" };
  return { tone: "urgent", label: wine.remaining > 0 ? "Open only" : "Empty" };
}

function Row({ wine, collector, currentYear, openWine }: {
  wine: TourWine;
  collector: boolean;
  currentYear: number;
  openWine: TourPanelProps["openWine"];
}) {
  const phase = phaseOf(wine, currentYear);
  const stock = !collector && isLow(wine) ? stockChip(wine) : null;
  return (
    <li className="border-b border-rule last:border-b-0">
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => openWine(wine.id)}
        className="focus-ring-inset flex min-h-11 w-full items-center gap-sm px-sm py-sm text-left hover:bg-surface-raised md:px-md"
      >
        <CapsuleThumb label={COLOUR_NAME[wine.colour]} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium text-ink">
            {wine.name} <span className="tabular text-ink-soft">{wine.vintage}</span>
          </span>
          <span className="block truncate text-body-sm text-ink-soft">
            {wine.producer} · {wine.region}
            <span className="hidden sm:inline"> · {wine.grape}</span>
          </span>
          <span className="mt-3xs flex flex-wrap items-center gap-xs">
            <StatusChip tone={PHASE_TONE[phase]}>{PHASE_LABEL[phase]}</StatusChip>
            <span className="text-micro text-grey tabular">{wine.from} to {wine.until}</span>
            {stock && <StatusChip tone={stock.tone}>{stock.label}</StatusChip>}
          </span>
          {!collector && (
            <span className="mt-3xs block text-ledger text-grey tabular">
              {wine.remaining > 0 ? `${wine.remaining} ml open` : "None open"}
              {wine.glass > 0 && ` · ${usd.format(wine.glass)} a glass`}
            </span>
          )}
        </span>
        <span className="flex shrink-0 flex-col items-end text-right">
          <span className="text-body-lg font-medium text-ink tabular">{wine.bottles}</span>
          <span className="text-micro text-grey">sealed</span>
          <span className="text-micro text-grey tabular">Bin {wine.bin}</span>
        </span>
        <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-grey" />
      </button>
    </li>
  );
}

function Ledger({ wines, collector, currentYear, openWine }: {
  wines: TourWine[];
  collector: boolean;
  currentYear: number;
  openWine: TourPanelProps["openWine"];
}) {
  const searchId = useId();
  const sortId = useId();
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(ALL.label);
  const [sort, setSort] = useState(collector ? "until" : "bin");
  const filters = collector ? COLLECTOR_FILTERS : VENUE_FILTERS;
  const terms = fold(query.trim()).split(/\s+/).filter(Boolean);
  const matches = wines.filter((wine) => {
    const index = searchIndex(wine);
    return terms.every((term) => index.includes(term));
  });
  const active = filters.find((item) => item.label === filter) ?? ALL;
  const rows = matches.filter((wine) => active.test(wine, currentYear)).sort(sortById(sort).compare);
  const sealed = rows.reduce((sum, wine) => sum + wine.bottles, 0);
  const summary = `${plural(rows.length, "wine")} · ${sealed} sealed`;
  // Announced for the reader's own search and filter; a confirmed change is announced by its receipt.
  const announced = useKeyedAnnouncement(`${filter}\u0000${query}`, summary);

  function showAll() {
    setQuery("");
    setFilter(ALL.label);
    search.current?.focus();
  }

  return (
    <section aria-label={collector ? "Collection" : "Inventory"} className="flex flex-col gap-sm">
      <Field id={searchId} label="Search the cellar" description="Wine, producer, grape, region or bin">
        {(a11y) => (
          <div className="focus-ring mt-xs flex min-h-11 items-center gap-xs rounded-pill border border-edge bg-surface px-md">
            <Search size={18} aria-hidden="true" className="shrink-0 text-grey" />
            <input
              {...a11y}
              ref={search}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="min-h-11 w-full min-w-0 bg-transparent text-body text-ink outline-none placeholder:text-grey"
              placeholder="Search"
            />
          </div>
        )}
      </Field>
      <div role="group" aria-label={collector ? "Drinking window" : "Stock status"} className="flex flex-wrap gap-xs">
        {filters.map((item) => (
          <PressButton
            key={item.label}
            aria-pressed={item.label === filter}
            onClick={() => setFilter(item.label)}
            className={cn(
              "inline-flex items-center gap-xs",
              item.label === filter && "border-ink bg-wash",
            )}
          >
            {item.label}
            <span className="tabular text-grey">{matches.filter((wine) => item.test(wine, currentYear)).length}</span>
          </PressButton>
        ))}
      </div>
      <div className="card-surface overflow-hidden rounded-card">
        <div className="flex flex-wrap items-end justify-between gap-sm border-b border-rule p-sm md:p-md">
          <p className="text-body-sm text-ink-soft">
            <span className="font-serif text-heading-sm text-ink">{plural(rows.length, "wine")}</span>
            <span className="tabular"> · {sealed} sealed</span>
          </p>
          <p role="status" aria-atomic="true" className="sr-only">{announced}</p>
          <Field id={sortId} label="Sort by" className="flex flex-col">
            {(a11y) => (
              <select
                {...a11y}
                value={sort}
                onChange={(event) => setSort(event.target.value)}
                className="focus-ring mt-3xs min-h-11 rounded-md border border-edge bg-surface px-sm text-control text-ink"
              >
                {SORTS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            )}
          </Field>
        </div>
        {rows.length > 0 ? (
          <ul aria-label="Wines">
            {rows.map((wine) => (
              <Row key={wine.id} wine={wine} collector={collector} currentYear={currentYear} openWine={openWine} />
            ))}
          </ul>
        ) : (
          <div className="flex flex-col items-start gap-sm p-md">
            <p className="text-body text-ink-soft">
              {wines.length > 0 ? "No wines match this selection." : "This cellar is empty."}
            </p>
            {wines.length > 0 && <PressButton onClick={showAll}>Show all wines</PressButton>}
          </div>
        )}
      </div>
    </section>
  );
}

export function CellarPanel({ wines, role, currentYear, openWine, go, propose }: TourPanelProps) {
  const collector = role === "collector";
  const pick = collector ? drinkFirst(wines, currentYear) : undefined;
  const sealed = wines.reduce((sum, wine) => sum + wine.bottles, 0);
  const open = wines.filter((wine) => wine.remaining > 0).length;
  return (
    <div className="flex flex-col gap-lg">
      <header className="flex flex-wrap items-end justify-between gap-sm">
        <div>
          <h1 className="font-serif text-heading text-ink">Cellar</h1>
          <p className="text-body-sm text-ink-soft tabular">
            {collector
              ? `${plural(sealed, "sealed bottle")} · ${plural(wines.length, "wine")}`
              : `${sealed} sealed · ${open} open`}
          </p>
        </div>
        {role === "staff" && (
          <PressButton tone="primary" onClick={() => go("service")} className="inline-flex items-center gap-xs">
            <Glass size={18} aria-hidden="true" />
            Service
          </PressButton>
        )}
        {(role === "owner" || role === "manager") && (
          <PressButton tone="primary" onClick={() => go("count")} className="inline-flex items-center gap-xs">
            <ClipboardCheck size={18} aria-hidden="true" />
            Count stock
          </PressButton>
        )}
      </header>
      {pick && <DrinkFirst wine={pick} currentYear={currentYear} openWine={openWine} propose={propose} />}
      <Ledger key={role} wines={wines} collector={collector} currentYear={currentYear} openWine={openWine} />
    </div>
  );
}

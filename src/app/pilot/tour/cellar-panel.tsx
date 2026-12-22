"use client";

import { useId, useRef, useState } from "react";
import { ChevronRight, ClipboardCheck, Search, Wine as Glass } from "lucide-react";
import { Field } from "@/components/field";
import { StatusChip, type WaxTone } from "@/components/status-chip";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { cn } from "@/lib/utils";
import type { TourColour, TourPanelProps, TourWine } from "./types";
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

function KpiCard({ label, value, sub }: { label: string; value: number; sub: string }) {
  return (
    <div className="prism-card tour-bento flex min-w-0 flex-col gap-xs rounded-[22px] p-md">
      <dt className="text-[11px] font-semibold uppercase tracking-[0.12em] text-grey">{label}</dt>
      <dd className="tabular text-[28px] font-semibold leading-none tracking-tight text-ink sm:text-[32px]">{value}</dd>
      <span className="text-caption text-grey">{sub}</span>
    </div>
  );
}

function DrinkFirst({ wine, currentYear, openWine, propose }: {
  wine: TourWine; currentYear: number; openWine: TourPanelProps["openWine"]; propose: TourPanelProps["propose"];
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="prism-card-merlot-frame tour-bento tour-bento-lift min-w-0">
      <div className="prism-card-merlot flex flex-col gap-md p-md md:p-lg lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-xs">
            <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-soft">
              <span aria-hidden="true" className="prism-merlot-dot h-1.5 w-1.5 rounded-pill" />
              Drink first
            </p>
            <StatusChip tone={wine.until === currentYear ? "attention" : "optimal"}>
              {wine.until === currentYear ? "Best by year end" : `Best through ${wine.until}`}
            </StatusChip>
            <span className="tabular rounded-pill bg-surface-sunken px-2.5 py-0.5 font-mono text-[11px] font-medium text-ink-soft">
              Bin {wine.bin} · {plural(wine.bottles, "bottle")}
            </span>
          </div>
          <div className="mt-sm min-w-0">
            <h2 id={headingId} className="font-serif text-[26px] leading-tight text-ink md:text-[30px]">
              {wine.name} <span className="tabular text-ink-soft">{wine.vintage}</span>
            </h2>
            <p className="mt-0.5 text-body-sm text-ink-soft">{COLOUR_NAME[wine.colour]} · {wine.producer} · {wine.region}</p>
          </div>
          <p className="mt-sm max-w-[60ch] text-body text-ink">{wine.note}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-xs lg:flex-col lg:items-stretch">
          <PressButton size="sm" tone="primary" aria-haspopup="dialog" onClick={() => propose(wine.id, "drink", 1)} className="prism-merlot-btn inline-flex items-center justify-center gap-xs px-4">
            <Glass size={16} aria-hidden="true" />
            Drink one
          </PressButton>
          <PressButton size="sm" aria-haspopup="dialog" onClick={() => openWine(wine.id)} className="prism-glass-btn font-medium">
            Details
          </PressButton>
        </div>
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
    <li className="border-b border-rule/80 last:border-b-0">
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => openWine(wine.id)}
        className="focus-ring-inset flex min-h-11 w-full items-center gap-sm px-md py-md text-left transition-colors hover:bg-surface-raised md:px-lg"
      >
        <span className="min-w-0 flex-1">
          <span className="block break-words text-body font-semibold text-ink">
            {wine.name} <span className="tabular font-medium text-ink-soft">{wine.vintage}</span>
          </span>
          <span className="mt-0.5 block break-words text-body-sm text-ink-soft">
            {COLOUR_NAME[wine.colour]} · {wine.producer} · {wine.region} · {wine.grape}
          </span>
          <span className="mt-xs flex flex-wrap items-center gap-xs">
            <StatusChip tone={PHASE_TONE[phase]}>{PHASE_LABEL[phase]}</StatusChip>
            <span className="tabular rounded-pill bg-surface-sunken px-2 py-0.5 text-[11px] font-medium text-grey">
              {wine.from} to {wine.until}
            </span>
            {stock && <StatusChip tone={stock.tone}>{stock.label}</StatusChip>}
          </span>
          {!collector && (
            <span className="mt-xs block text-caption text-grey tabular">
              {wine.remaining > 0 ? `${wine.remaining} ml open` : "None open"}
              {wine.glass > 0 && ` · ${usd.format(wine.glass)} a glass`}
            </span>
          )}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5 text-right">
          <span className="tabular text-[20px] font-semibold leading-none text-ink">{wine.bottles}</span>
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-grey">sealed</span>
          <span className="tabular mt-0.5 rounded-pill bg-surface-sunken px-2 py-0.5 font-mono text-[11px] text-ink-soft">
            Bin {wine.bin}
          </span>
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

  function showAll() {
    setQuery("");
    setFilter(ALL.label);
    search.current?.focus();
  }

  return (
    <section aria-label={collector ? "Collection" : "Inventory"} className="flex flex-col gap-md">
      <div className="flex flex-col gap-sm lg:flex-row lg:flex-wrap lg:items-end lg:justify-between">
        <Field id={searchId} label="Search the cellar" description="Wine, producer, grape, region or bin" className="min-w-0 lg:min-w-72 lg:max-w-[28rem] lg:flex-1">
          {(a11y) => (
            <div className="prism-glass-btn focus-ring mt-xs flex min-h-11 items-center gap-xs rounded-pill px-3.5">
              <Search size={16} aria-hidden="true" className="shrink-0 text-grey" />
              <input
                {...a11y}
                ref={search}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="min-h-11 w-full min-w-0 bg-transparent text-sm text-ink outline-none placeholder:text-grey"
                placeholder="Search wines, bins, grapes..."
              />
            </div>
          )}
        </Field>
        <div role="group" aria-label={collector ? "Drinking window" : "Stock status"} className="flex flex-wrap gap-xs">
          {filters.map((item) => {
            const pressed = item.label === filter;
            const count = matches.filter((wine) => item.test(wine, currentYear)).length;
            return (
              <PressButton
                key={item.label}
                size="sm"
                aria-pressed={pressed}
                onClick={() => setFilter(item.label)}
                className={cn(
                  "inline-flex items-center gap-xs transition-all",
                  pressed ? "prism-merlot-btn font-semibold" : "prism-glass-btn font-medium",
                )}
              >
                {item.label}
                <span className={cn("tabular rounded-pill px-1.5 py-0.5 text-[11px] font-semibold", pressed ? "bg-white/20 text-white" : "bg-surface-sunken text-grey")}>
                  {count}
                </span>
              </PressButton>
            );
          })}
        </div>
      </div>

      <div className="prism-card overflow-hidden rounded-[24px]">
        <div className="flex flex-wrap items-center justify-between gap-sm border-b border-rule/80 px-md py-md md:px-lg">
          <p className="text-body-sm text-ink-soft">
            <span className="font-serif text-heading-sm text-ink">{plural(rows.length, "wine")}</span>
            <span className="tabular"> · {sealed} sealed</span>
          </p>
          <Field id={sortId} label="Sort by" className="flex items-center gap-xs">
            {(a11y) => (
              <SelectField
                {...a11y}
                value={sort}
                onChange={(event) => setSort(event.target.value)}
                className="focus-ring prism-glass-btn min-h-11 rounded-pill px-3.5 text-sm font-medium transition-all"
              >
                {SORTS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </SelectField>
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
          <div className="flex flex-col items-start gap-sm p-lg">
            <p className="text-body text-ink-soft">
              {wines.length > 0 ? "No wines match this selection." : "This cellar is empty."}
            </p>
            {wines.length > 0 && <PressButton size="sm" onClick={showAll} className="prism-glass-btn font-medium">Show all wines</PressButton>}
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
  const kpis = collector
    ? [
        { label: "Sealed bottles", value: sealed, sub: `Across ${plural(wines.length, "bin")}` },
        { label: "Ready now", value: wines.filter((w) => phaseOf(w, currentYear) === "ready").reduce((s, w) => s + w.bottles, 0), sub: `In window in ${currentYear}` },
        { label: "Past window", value: wines.filter((w) => phaseOf(w, currentYear) === "past").length, sub: "Needs tasting soon" },
        { label: "Unique labels", value: wines.length, sub: "Active bins" },
      ]
    : [
        { label: "Sealed bottles", value: sealed, sub: `Across ${plural(wines.length, "bin")}` },
        { label: "Open bottles", value: open, sub: "Ready to pour" },
        { label: "By the glass", value: wines.filter((w) => w.glass > 0).length, sub: "Active pours" },
        { label: "Low stock", value: wines.filter(isLow).length, sub: "Two bottles or fewer" },
      ];

  return (
    <div className="flex flex-col gap-lg">
      <header className="flex flex-wrap items-end justify-between gap-sm">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-grey">{collector ? "Collection" : "Inventory"}</p>
          <h1 className="font-serif text-heading text-ink">Cellar</h1>
          <p className="mt-2xs text-body-sm text-ink-soft tabular">
            {collector ? `${plural(sealed, "sealed bottle")} · ${plural(wines.length, "wine")}` : `${sealed} sealed · ${open} open`}
          </p>
        </div>
        {role === "staff" && (
          <PressButton size="sm" tone="primary" onClick={() => go("service")} className="prism-merlot-btn inline-flex items-center gap-xs px-4">
            <Glass size={16} aria-hidden="true" />
            Service
          </PressButton>
        )}
        {(role === "owner" || role === "manager") && (
          <PressButton size="sm" tone="primary" onClick={() => go("count")} className="prism-merlot-btn inline-flex items-center gap-xs px-4">
            <ClipboardCheck size={16} aria-hidden="true" />
            Count stock
          </PressButton>
        )}
      </header>

      <dl className="grid grid-cols-2 gap-sm lg:grid-cols-4">
        {kpis.map((item) => <KpiCard key={item.label} {...item} />)}
      </dl>

      {pick && <DrinkFirst wine={pick} currentYear={currentYear} openWine={openWine} propose={propose} />}
      <Ledger key={role} wines={wines} collector={collector} currentYear={currentYear} openWine={openWine} />
    </div>
  );
}

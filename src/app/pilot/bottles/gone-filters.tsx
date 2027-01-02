"use client";

import { Check, Search, X } from "lucide-react";
import { useId, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { OwnBottle } from "@/domains/pilot/bottles/port";
import { foldSearchText } from "@/lib/pilot/fold-search-text";
import { cn } from "@/lib/utils";
import { INPUT } from "../setup/setup-api";
import { stateWords, vintageWords } from "./history-words";

export const GONE_FILTER_MIN_ROWS = 2;

export type GoneStatus = OwnBottle["state"]["status"];
export type GoneStatusFilter = "all" | GoneStatus;
export type IndexedGoneBottle = {
  bottle: OwnBottle;
  what: string;
  now: string;
  tail: string;
  haystack: string;
};
export type GoneStatusChip = { value: GoneStatusFilter; label: string; count: number };

const STATUS_ORDER: readonly GoneStatus[] = ["sealed", "open", "closed"];
const STATUS_LABELS: Record<GoneStatus, string> = {
  sealed: "Sealed",
  open: "Open",
  closed: "Finished",
};

function searchTerms(query: string): string[] {
  return foldSearchText(query.trim()).split(/\s+/).filter(Boolean);
}

/** Formats visible row text matching GoneBottles's original wording. */
export const goneRowWords = ({ wine, ...bottle }: OwnBottle) => ({
  what: `${wine.producerName}, ${wine.wineName}, ${vintageWords(wine)}`,
  now: stateWords({ ...bottle, gone: false }),
});

/** Precomputes display text and folded search haystacks once per loaded list. */
export function indexGoneBottles(
  rows: readonly OwnBottle[],
  tailOf: (bottleId: string) => string,
): IndexedGoneBottle[] {
  return rows.map((bottle) => {
    const { what, now } = goneRowWords(bottle);
    const tail = tailOf(bottle.bottleId);
    const tailText = tail ? `Bottle ID ${tail}` : "";
    return {
      bottle,
      what,
      now,
      tail,
      haystack: foldSearchText(`${what} ${now} ${bottle.capacityMl} ml ${tailText}`),
    };
  });
}

export function matchGoneSearch(indexed: readonly IndexedGoneBottle[], query: string): IndexedGoneBottle[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((entry) => terms.every((term) => entry.haystack.includes(term)));
}

/** Builds cross-filtered status chips when 2+ statuses exist in the loaded list (or a status filter is active). */
export function buildGoneStatusChips(
  allIndexed: readonly IndexedGoneBottle[],
  searchMatched: readonly IndexedGoneBottle[],
  active: GoneStatusFilter,
): GoneStatusChip[] {
  const present = new Set<GoneStatus>();
  for (const { bottle } of allIndexed) present.add(bottle.state.status);
  if (present.size < 2 && active === "all") return [];

  const counts: Record<GoneStatus, number> = { sealed: 0, open: 0, closed: 0 };
  for (const { bottle } of searchMatched) counts[bottle.state.status] += 1;

  const chips: GoneStatusChip[] = [{ value: "all", label: "All", count: searchMatched.length }];
  for (const status of STATUS_ORDER) {
    if (present.has(status) || active === status) {
      chips.push({ value: status, label: STATUS_LABELS[status], count: counts[status] });
    }
  }
  return chips;
}

export function selectGoneBottles(
  searchMatched: readonly IndexedGoneBottle[],
  status: GoneStatusFilter,
): IndexedGoneBottle[] {
  if (status === "all") return [...searchMatched];
  return searchMatched.filter(({ bottle }) => bottle.state.status === status);
}

const chipClass = (active: boolean) => cn(
  "inline-flex min-h-11 items-center gap-xs rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse forced-colors:border-2 forced-colors:underline forced-colors:underline-offset-4"
    : "border-edge bg-surface text-ink hover:border-ink",
);

type Props = {
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (value: string) => void;
  onClearQuery: () => void;
  status: GoneStatusFilter;
  chips: readonly GoneStatusChip[];
  onStatus: (value: GoneStatusFilter) => void;
  hasFilters: boolean;
  hasMatches: boolean;
  onClearAll: () => void;
};

/** Folded search and cross-filtered status chips for loaded bottles that left the collection. */
export function GoneBottleFilters({
  searchRef,
  query,
  onQuery,
  onClearQuery,
  status,
  chips,
  onStatus,
  hasFilters,
  hasMatches,
  onClearAll,
}: Props) {
  const searchId = useId();
  return (
    <div role="search" aria-label="Search loaded bottles" className="grid w-full gap-sm">
      <div className="grid gap-xs">
        <label htmlFor={searchId} className="text-control font-medium">Search loaded bottles</label>
        <div className="relative">
          <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-ink-soft" />
          <input
            ref={searchRef}
            id={searchId}
            type="search"
            maxLength={160}
            autoComplete="off"
            enterKeyHint="search"
            placeholder="Producer, wine, vintage or status"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            className={cn(INPUT, "mt-0 pl-10 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear bottle search"
              onClick={onClearQuery}
              className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
            >
              <X size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {chips.length > 0 || (hasFilters && hasMatches) ? (
        <div className="flex flex-wrap items-center justify-between gap-sm">
          {chips.length > 0 ? (
            <div role="group" aria-label="Filter loaded bottles by status" className="flex flex-wrap gap-xs">
              {chips.map((option) => {
                const active = status === option.value;
                return (
                  <button key={option.value} type="button" aria-pressed={active} onClick={() => onStatus(option.value)} className={chipClass(active)}>
                    {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                    <span>{option.label} ({option.count})</span>
                  </button>
                );
              })}
            </div>
          ) : <span />}
          {hasFilters && hasMatches ? (
            <PressButton size="sm" onClick={onClearAll}>Clear filters</PressButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

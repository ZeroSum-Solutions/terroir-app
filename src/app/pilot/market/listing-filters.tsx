"use client";

import { Check, Search, X } from "lucide-react";
import { useEffect, useId, useRef, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { foldSearchText } from "@/lib/pilot/fold-search-text";
import { cn } from "@/lib/utils";
import { INPUT } from "../setup/setup-api";
import { focusIsFree } from "./focus";
import { personWords } from "./market-parts";
import { amountText, dayWords, ownStateWords, priceWords, vintageWords } from "./market-words";
import type { RowOf } from "./use-market-pages";

export const MARKET_FILTER_MIN_ROWS = 2;

export type BrowseCard = RowOf<{ view: "browse" }>;
export type OwnCard = RowOf<{ view: "mine" }>;

export type BrowseOfferFilter = "all" | "priced" | "offers";
export type OwnListingFilter = "all" | "activity" | "open" | "agreed" | "off";

export type IndexedListing<T> = { row: T; haystack: string };
export type FilterChipOption<T extends string> = { value: T; label: string; count: number };

const OWN_CHIP_LABELS: Record<Exclude<OwnListingFilter, "all">, string> = {
  activity: "Questions & offers",
  open: "On show",
  agreed: "Agreed",
  off: "Off show",
};
const OWN_CHIP_ORDER: readonly Exclude<OwnListingFilter, "all">[] = ["activity", "open", "agreed", "off"];

function searchTerms(query: string): string[] {
  return foldSearchText(query.trim()).split(/\s+/).filter(Boolean);
}

function commonListingText(row: BrowseCard): string {
  const wine = row.wine
    ? `${row.wine.name} ${row.wine.producer} ${vintageWords(row.wine.vintage)}`
    : "A bottle without a wine page";
  const price = row.price
    ? `${priceWords(row.price)} ${amountText(row.price)} ${row.price.currency}`
    : row.state === "open"
      ? "Waits for offers"
      : "No price given";
  return `${wine} ${row.sizeMl} ml ${price} ${dayWords(row.listedAt)}`;
}

/** Precomputes folded search haystacks once per loaded Browse listing list. */
export function indexBrowseListings(rows: readonly BrowseCard[], includeSeller: boolean): IndexedListing<BrowseCard>[] {
  return rows.map((row) => {
    const seller = includeSeller
      ? `${personWords(row.seller)} ${row.seller.state === "member" ? `@${row.seller.handle} ${row.seller.handle}` : ""}`
      : "";
    return { row, haystack: foldSearchText(`${commonListingText(row)} ${seller}`) };
  });
}

/** Precomputes folded search haystacks once per loaded MyListings list. */
export function indexOwnListings(rows: readonly OwnCard[]): IndexedListing<OwnCard>[] {
  return rows.map((row) => {
    const state = row.own.hidden
      ? `hidden moderator ${row.state === "ended" || row.state === "agreed" ? ownStateWords(row, row.own.outcome) : ""}`
      : ownStateWords(row, row.own.outcome);
    return { row, haystack: foldSearchText(`${commonListingText(row)} ${state}`) };
  });
}

export function matchListingSearch<T>(indexed: readonly IndexedListing<T>[], query: string): IndexedListing<T>[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((item) => terms.every((term) => item.haystack.includes(term)));
}

export function buildBrowseOfferChips(
  allRows: readonly BrowseCard[],
  searchMatched: readonly IndexedListing<BrowseCard>[],
  active: BrowseOfferFilter,
): FilterChipOption<BrowseOfferFilter>[] {
  let hasPriced = false;
  let hasOffers = false;
  for (const row of allRows) {
    if (row.price !== null) hasPriced = true;
    else hasOffers = true;
  }
  if (!(hasPriced && hasOffers) && active === "all") return [];

  let pricedCount = 0;
  let offersCount = 0;
  for (const { row } of searchMatched) {
    if (row.price !== null) pricedCount += 1;
    else offersCount += 1;
  }
  return [
    { value: "all", label: "All", count: searchMatched.length },
    { value: "priced", label: "With price", count: pricedCount },
    { value: "offers", label: "Waits for offers", count: offersCount },
  ];
}

export function selectBrowseListings(
  searchMatched: readonly IndexedListing<BrowseCard>[],
  offer: BrowseOfferFilter,
): BrowseCard[] {
  if (offer === "priced") return searchMatched.filter(({ row }) => row.price !== null).map(({ row }) => row);
  if (offer === "offers") return searchMatched.filter(({ row }) => row.price === null).map(({ row }) => row);
  return searchMatched.map(({ row }) => row);
}

const ownBucket = (row: OwnCard): "open" | "agreed" | "off" => {
  if (row.own.hidden) return "off";
  if (row.state === "open") return row.seller.state === "member" && row.wine !== null ? "open" : "off";
  if (row.state === "agreed") return "agreed";
  return "off";
};

const hasOwnActivity = (row: OwnCard) => !row.own.hidden && (row.own.enquiries > 0 || row.own.waitingOffers > 0);

function matchesOwnFilter(row: OwnCard, filter: OwnListingFilter): boolean {
  if (filter === "all") return true;
  if (filter === "activity") return hasOwnActivity(row);
  return ownBucket(row) === filter;
}

export function buildOwnListingChips(
  allRows: readonly OwnCard[],
  searchMatched: readonly IndexedListing<OwnCard>[],
  active: OwnListingFilter,
): FilterChipOption<OwnListingFilter>[] {
  const presentBuckets = new Set<"open" | "agreed" | "off">();
  let withActivity = 0;
  for (const row of allRows) {
    presentBuckets.add(ownBucket(row));
    if (hasOwnActivity(row)) withActivity += 1;
  }
  const hasActivitySplit = withActivity > 0 && withActivity < allRows.length;
  const hasBucketSplit = presentBuckets.size >= 2;
  if (!hasActivitySplit && !hasBucketSplit && active === "all") return [];

  const counts: Record<Exclude<OwnListingFilter, "all">, number> = { activity: 0, open: 0, agreed: 0, off: 0 };
  for (const { row } of searchMatched) {
    if (hasOwnActivity(row)) counts.activity += 1;
    counts[ownBucket(row)] += 1;
  }

  const chips: FilterChipOption<OwnListingFilter>[] = [{ value: "all", label: "All", count: searchMatched.length }];
  for (const key of OWN_CHIP_ORDER) {
    const show = key === "activity"
      ? hasActivitySplit || active === "activity"
      : (hasBucketSplit && presentBuckets.has(key)) || active === key;
    if (show) chips.push({ value: key, label: OWN_CHIP_LABELS[key], count: counts[key] });
  }
  return chips;
}

export function selectOwnListings(
  searchMatched: readonly IndexedListing<OwnCard>[],
  filter: OwnListingFilter,
): OwnCard[] {
  return searchMatched.filter(({ row }) => matchesOwnFilter(row, filter)).map(({ row }) => row);
}

const chipClass = (active: boolean) => cn(
  "inline-flex min-h-11 items-center gap-xs rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse forced-colors:border-2 forced-colors:underline forced-colors:underline-offset-4"
    : "border-edge bg-surface text-ink hover:border-ink",
);

type Props<T extends string> = {
  searchRef: RefObject<HTMLInputElement | null>;
  label: string;
  placeholder: string;
  groupLabel: string;
  query: string;
  onQuery: (value: string) => void;
  onClearQuery: () => void;
  chip: T;
  chips: readonly FilterChipOption<T>[];
  onChip: (value: T) => void;
  hasActiveFilters: boolean;
  hasMatches: boolean;
  onClearAll: () => void;
};

/** Folded search and cross-filtered chips for loaded Market listings (preserves chronological order). */
export function MarketListingFilters<T extends string>({
  searchRef,
  label,
  placeholder,
  groupLabel,
  query,
  onQuery,
  onClearQuery,
  chip,
  chips,
  onChip,
  hasActiveFilters,
  hasMatches,
  onClearAll,
}: Props<T>) {
  const searchId = useId();
  const hadFocus = useRef(false);
  const restoreSearch = useRef(false);
  const showChips = chips.length > 0;
  const hadChips = useRef(showChips);

  // Runs before PagedRows's useFocusKept(box) so focus lands on the search input instead of the list wrapper.
  useEffect(() => {
    const chipsCollapsed = hadChips.current && !showChips;
    hadChips.current = showChips;
    if (restoreSearch.current) {
      restoreSearch.current = false;
      searchRef.current?.focus();
    } else if (chipsCollapsed && hadFocus.current && focusIsFree(null)) {
      searchRef.current?.focus();
    }
  }, [query, chip, showChips, searchRef]);

  const handleClearQuery = () => { restoreSearch.current = true; onClearQuery(); };
  const handleClearAll = () => { restoreSearch.current = true; onClearAll(); };

  return (
    <div
      role="search"
      aria-label={label}
      className="grid w-full gap-sm"
      onFocusCapture={() => { hadFocus.current = true; }}
      onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hadFocus.current = false; }}
    >
      <div className="grid gap-xs">
        <label htmlFor={searchId} className="text-control font-medium">{label}</label>
        <div className="relative">
          <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-ink-soft" />
          <input
            ref={searchRef}
            id={searchId}
            type="search"
            maxLength={160}
            autoComplete="off"
            enterKeyHint="search"
            placeholder={placeholder}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            className={cn(INPUT, "mt-0 pl-10 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear listing search"
              onClick={handleClearQuery}
              className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
            >
              <X size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {showChips || (hasActiveFilters && hasMatches) ? (
        <div className="flex flex-wrap items-center justify-between gap-sm">
          {showChips ? (
            <div role="group" aria-label={groupLabel} className="flex flex-wrap gap-xs">
              {chips.map((option) => {
                const active = chip === option.value;
                return (
                  <button key={option.value} type="button" aria-pressed={active} onClick={() => onChip(option.value)} className={chipClass(active)}>
                    {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                    <span>{option.label} ({option.count})</span>
                  </button>
                );
              })}
            </div>
          ) : <span />}
          {hasActiveFilters && hasMatches ? (
            <PressButton size="sm" onClick={handleClearAll}>Clear filters</PressButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

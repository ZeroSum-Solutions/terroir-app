"use client";

import { Check, Search, X } from "lucide-react";
import { useId, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { PriceRow } from "@/domains/pilot/reviews/port";
import { cn } from "@/lib/utils";
import { amountText, priceWords } from "../market/market-words";
import { INPUT } from "../setup/setup-api";
import { foldReviewText } from "./review-filters";
import { dateWords, vintageLabel } from "./reviews-words";

export const PRICE_FILTER_MIN_ROWS = 2;

export type PriceSortOrder = "recent" | "lowest" | "highest";
export type IndexedPrice = { row: PriceRow; index: number; amountMinor: bigint; haystack: string };
export type PriceCurrencyCounts = { all: number; byCurrency: Record<string, number> };

const SORT_OPTIONS: readonly [PriceSortOrder, string][] = [
  ["recent", "Most recent"],
  ["lowest", "Lowest price"],
  ["highest", "Highest price"],
];
const isPriceSortOrder = (value: string): value is PriceSortOrder =>
  SORT_OPTIONS.some(([order]) => order === value);

function parseMinorAmount(raw: string): bigint {
  try {
    return /^\d+$/.test(raw) ? BigInt(raw) : BigInt(0);
  } catch {
    return BigInt(0);
  }
}

function searchTerms(query: string): string[] {
  return foldReviewText(query.trim()).split(/\s+/).filter(Boolean);
}

/** Precomputes folded search haystacks and exact BigInt minor amounts once per loaded price list. */
export function indexPrices(rows: readonly PriceRow[]): IndexedPrice[] {
  return rows.map((row, index) => {
    const formatted = priceWords(row.price);
    const ungrouped = amountText(row.price);
    const vintage = vintageLabel(row.vintage);
    const seen = dateWords(row.seenOn);
    return {
      row,
      index,
      amountMinor: parseMinorAmount(row.price.amountMinor),
      haystack: foldReviewText(`${row.shop} ${vintage} ${formatted} ${ungrouped} ${row.price.currency} ${row.seenOn} ${seen}`),
    };
  });
}

export function matchPriceSearch(indexed: readonly IndexedPrice[], query: string): IndexedPrice[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((item) => terms.every((term) => item.haystack.includes(term)));
}

/** Orders distinct currencies by frequency descending (then code ascending), keeping a stale active selection visible. */
export function listPriceCurrencies(indexed: readonly IndexedPrice[], activeCurrency: string): string[] {
  const totals = new Map<string, number>();
  for (const item of indexed) {
    const code = item.row.price.currency;
    totals.set(code, (totals.get(code) ?? 0) + 1);
  }
  const ordered = [...totals.entries()]
    .sort(([codeA, countA], [codeB, countB]) => countB - countA || codeA.localeCompare(codeB))
    .map(([code]) => code);
  if (activeCurrency !== "all" && !totals.has(activeCurrency)) {
    ordered.push(activeCurrency);
  }
  return ordered;
}

export function countPriceCurrencies(
  searchMatched: readonly IndexedPrice[],
  currencies: readonly string[],
): PriceCurrencyCounts {
  const byCurrency: Record<string, number> = {};
  for (const code of currencies) byCurrency[code] = 0;
  for (const item of searchMatched) {
    const code = item.row.price.currency;
    byCurrency[code] = (byCurrency[code] ?? 0) + 1;
  }
  return { all: searchMatched.length, byCurrency };
}

/** Applies currency filter and deterministic exact-amount sorting when a single currency is in scope. */
export function selectPrices(
  searchMatched: readonly IndexedPrice[],
  currency: string,
  order: PriceSortOrder,
  canSortByPrice: boolean,
): PriceRow[] {
  const filtered = currency === "all"
    ? [...searchMatched]
    : searchMatched.filter((item) => item.row.price.currency === currency);
  if (canSortByPrice && order === "lowest") {
    filtered.sort((a, b) => (a.amountMinor < b.amountMinor ? -1 : a.amountMinor > b.amountMinor ? 1 : a.index - b.index));
  } else if (canSortByPrice && order === "highest") {
    filtered.sort((a, b) => (a.amountMinor > b.amountMinor ? -1 : a.amountMinor < b.amountMinor ? 1 : a.index - b.index));
  }
  return filtered.map((item) => item.row);
}

const chipClass = (active: boolean) => cn(
  "inline-flex min-h-11 items-center gap-xs rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse forced-colors:border-2 forced-colors:underline forced-colors:underline-offset-4"
    : "border-edge bg-surface text-ink hover:border-ink",
);

type Props = {
  searchRef: RefObject<HTMLInputElement | null>;
  sortRef: RefObject<HTMLSelectElement | null>;
  query: string;
  onQuery: (value: string) => void;
  onClearQuery: () => void;
  currency: string;
  onCurrency: (value: string) => void;
  currencies: readonly string[];
  showCurrencyChips: boolean;
  counts: PriceCurrencyCounts;
  order: PriceSortOrder;
  onOrder: (value: PriceSortOrder) => void;
  canSortByPrice: boolean;
  hasActiveControls: boolean;
  hasMatches: boolean;
  withVintage: boolean;
  onClearAll: () => void;
};

/** Search, currency filter chips, and currency-safe sorting for loaded wine prices. */
export function PriceFilters({
  searchRef,
  sortRef,
  query,
  onQuery,
  onClearQuery,
  currency,
  onCurrency,
  currencies,
  showCurrencyChips,
  counts,
  order,
  onOrder,
  canSortByPrice,
  hasActiveControls,
  hasMatches,
  withVintage,
  onClearAll,
}: Props) {
  const searchId = useId();
  const sortId = useId();

  return (
    <div role="search" aria-label="Filter loaded prices" className="my-sm grid w-full gap-sm">
      <div className={cn("grid gap-sm", canSortByPrice ? "sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" : undefined)}>
        <div className="grid gap-xs">
          <label htmlFor={searchId} className="text-control font-medium">Search loaded prices</label>
          <div className="relative">
            <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-ink-soft" />
            <input
              ref={searchRef}
              id={searchId}
              type="search"
              maxLength={160}
              autoComplete="off"
              enterKeyHint="search"
              placeholder={withVintage ? "Shop, vintage or amount" : "Shop or amount"}
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              className={cn(INPUT, "mt-0 pl-10 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear price search"
                onClick={onClearQuery}
                className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
              >
                <X size={20} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        {canSortByPrice ? (
          <div className="grid gap-xs">
            <label htmlFor={sortId} className="text-control font-medium">Sort prices</label>
            <SelectField
              ref={sortRef}
              id={sortId}
              className={cn(INPUT, "mt-0")}
              value={order}
              onChange={(event) => {
                if (isPriceSortOrder(event.target.value)) onOrder(event.target.value);
              }}
            >
              {SORT_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </SelectField>
          </div>
        ) : null}
      </div>

      {showCurrencyChips || (hasActiveControls && hasMatches) ? (
        <div className="flex flex-wrap items-center justify-between gap-sm">
          {showCurrencyChips ? (
            <div className="grid gap-2xs">
              <div role="group" aria-label="Filter loaded prices by currency" className="flex flex-wrap gap-xs">
                <button type="button" aria-pressed={currency === "all"} onClick={() => onCurrency("all")} className={chipClass(currency === "all")}>
                  {currency === "all" ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                  <span>All ({counts.all})</span>
                </button>
                {currencies.map((code) => {
                  const active = currency === code;
                  return (
                    <button key={code} type="button" aria-pressed={active} onClick={() => onCurrency(code)} className={chipClass(active)}>
                      {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                      <span>{code} ({counts.byCurrency[code] ?? 0})</span>
                    </button>
                  );
                })}
              </div>
              {!canSortByPrice ? (
                <p className="text-body-sm text-ink-soft">Choose a currency to sort by price.</p>
              ) : null}
            </div>
          ) : <span />}
          {hasActiveControls && hasMatches ? (
            <PressButton size="sm" onClick={onClearAll}>Clear filters</PressButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

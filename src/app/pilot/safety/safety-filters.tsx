"use client";

import { Search, X } from "lucide-react";
import { useId, type RefObject } from "react";

import { SelectField } from "@/components/terroir-ui/select-field";
import { foldSearchText } from "@/lib/pilot/fold-search-text";
import { cn } from "@/lib/utils";

import { INPUT } from "../setup/setup-api";

export const SAFETY_FILTER_MIN_ROWS = 2;

export type SafetyFilterChoice<Row> = {
  id: string;
  label: string;
  match: (row: Row) => boolean;
};

export type SafetyListFilterConfig<Row> = {
  searchLabel: string;
  placeholder: string;
  clearSearchLabel: string;
  textOf: (row: Row) => string;
  categoryLabel?: string;
  allCategoryLabel?: string;
  categories?: readonly SafetyFilterChoice<Row>[];
  singular: string;
  plural: string;
  /** Optional controlled search query owned by the parent section (e.g. for reconciling row prompts across refreshes). */
  query?: string;
  onQuery?: (value: string) => void;
};

export type IndexedSafetyRow<Row> = {
  row: Row;
  key: string;
  haystack: string;
};

function searchTerms(query: string): string[] {
  return foldSearchText(query.trim()).split(/\s+/).filter(Boolean);
}

/** Precomputes folded search haystacks once per loaded list. */
export function indexSafetyRows<Row>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
  textOf: (row: Row) => string,
): IndexedSafetyRow<Row>[] {
  return rows.map((row) => ({
    row,
    key: keyOf(row),
    haystack: foldSearchText(textOf(row)),
  }));
}

export function matchSafetySearch<Row>(
  indexed: readonly IndexedSafetyRow<Row>[],
  query: string,
): IndexedSafetyRow<Row>[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((entry) => terms.every((term) => entry.haystack.includes(term)));
}

export function countSafetyCategories<Row>(
  entries: readonly IndexedSafetyRow<Row>[],
  categories: readonly SafetyFilterChoice<Row>[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const choice of categories) {
    let n = 0;
    for (const entry of entries) {
      if (choice.match(entry.row)) n += 1;
    }
    counts[choice.id] = n;
  }
  return counts;
}

export function filterSafetyByCategory<Row>(
  entries: readonly IndexedSafetyRow<Row>[],
  categoryId: string,
  categories: readonly SafetyFilterChoice<Row>[] | undefined,
): IndexedSafetyRow<Row>[] {
  if (categoryId === "all" || !categories) return [...entries];
  const chosen = categories.find((item) => item.id === categoryId);
  if (!chosen) return [...entries];
  return entries.filter((entry) => chosen.match(entry.row));
}

type BarProps = {
  searchRef: RefObject<HTMLInputElement | null>;
  searchLabel: string;
  placeholder: string;
  clearSearchLabel: string;
  query: string;
  onQuery: (value: string) => void;
  onClearQuery: () => void;
  categoryLabel?: string;
  allCategoryLabel?: string;
  categoryOptions: readonly { id: string; label: string; count: number }[];
  totalMatchedCount: number;
  category: string;
  onCategory: (value: string) => void;
  showCategory: boolean;
};

/** Progressive search + optional native select filter bar for a SafetyList section. */
export function SafetyFilterBar({
  searchRef,
  searchLabel,
  placeholder,
  clearSearchLabel,
  query,
  onQuery,
  onClearQuery,
  categoryLabel,
  allCategoryLabel,
  categoryOptions,
  totalMatchedCount,
  category,
  onCategory,
  showCategory,
}: BarProps) {
  const searchId = useId();
  const categoryId = useId();

  return (
    <div role="search" aria-label={searchLabel} className="mt-md grid w-full gap-sm">
      <div className={cn("grid gap-sm", showCategory ? "sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]" : undefined)}>
        <div className="grid gap-xs">
          <label htmlFor={searchId} className="text-control font-medium">{searchLabel}</label>
          <div className="relative">
            <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-soft" />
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
                aria-label={clearSearchLabel}
                onClick={onClearQuery}
                className="absolute right-0.5 top-1/2 grid min-h-11 min-w-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
              >
                <X size={20} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        {showCategory && categoryLabel ? (
          <div className="grid gap-xs">
            <label htmlFor={categoryId} className="text-control font-medium">{categoryLabel}</label>
            <SelectField
              id={categoryId}
              className={cn(INPUT, "mt-0")}
              value={category}
              onChange={(event) => onCategory(event.target.value)}
            >
              <option value="all">{allCategoryLabel ?? "All"} ({totalMatchedCount})</option>
              {categoryOptions.map((option) => (
                <option key={option.id} value={option.id}>{option.label} ({option.count})</option>
              ))}
            </SelectField>
          </div>
        ) : null}
      </div>
    </div>
  );
}

"use client";

import { Search, X } from "lucide-react";
import { useId, type RefObject } from "react";

import { SelectField } from "@/components/terroir-ui/select-field";
import { foldSearchText } from "@/lib/pilot/fold-search-text";
import { cn } from "@/lib/utils";

import { INPUT } from "../setup/setup-api";

export const CLUB_LIST_FILTER_MIN_ROWS = 2;

export type ClubListCategory<Row> = {
  id: string;
  label: string;
  match: (row: Row) => boolean;
};

export type ClubListFilterConfig<Row> = {
  /** Omit or leave undefined to show only the category select (e.g. above another search form on the same page). */
  searchLabel?: string;
  placeholder?: string;
  clearSearchLabel?: string;
  textOf?: (row: Row) => string;
  categoryLabel?: string;
  allCategoryLabel?: string;
  categories?: readonly ClubListCategory<Row>[];
  singular: string;
  plural: string;
  /** Minimum loaded rows before showing controls (defaults to CLUB_LIST_FILTER_MIN_ROWS). */
  minRows?: number;
  /** Optional controlled search query owned by the parent section. */
  query?: string;
  onQuery?: (value: string) => void;
  /** Optional controlled category value owned by the parent section (e.g. to reconcile off-screen command errors). */
  category?: string;
  onCategory?: (value: string) => void;
  /** Optional focus hooks so parent section-level problem banners never steal focus from filter controls. */
  onFilterFocusChange?: (focused: boolean) => void;
  /** Keep unmatched rows mounted with `hidden` so per-row unsent state (such as report drafts) survives filtering. */
  preserveHiddenRows?: boolean;
};

export type IndexedClubRow<Row> = {
  row: Row;
  key: string;
  haystack: string;
};

export function indexClubRows<Row>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
  textOf?: (row: Row) => string,
): IndexedClubRow<Row>[] {
  return rows.map((row) => ({
    row,
    key: keyOf(row),
    haystack: textOf ? foldSearchText(textOf(row)) : "",
  }));
}

export function matchClubSearch<Row>(
  indexed: readonly IndexedClubRow<Row>[],
  query: string,
): IndexedClubRow<Row>[] {
  const terms = foldSearchText(query.trim()).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((entry) => terms.every((term) => entry.haystack.includes(term)));
}

export function countClubCategories<Row>(
  entries: readonly IndexedClubRow<Row>[],
  categories: readonly ClubListCategory<Row>[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const choice of categories) {
    let total = 0;
    for (const entry of entries) {
      if (choice.match(entry.row)) total += 1;
    }
    counts[choice.id] = total;
  }
  return counts;
}

export function filterClubRowsByCategory<Row>(
  entries: readonly IndexedClubRow<Row>[],
  categoryId: string,
  categories: readonly ClubListCategory<Row>[] | undefined,
): IndexedClubRow<Row>[] {
  if (categoryId === "all" || !categories) return [...entries];
  const chosen = categories.find((item) => item.id === categoryId);
  if (!chosen) return [...entries];
  return entries.filter((entry) => chosen.match(entry.row));
}

type BarProps = {
  searchRef: RefObject<HTMLInputElement | null>;
  selectRef: RefObject<HTMLSelectElement | null>;
  searchLabel?: string;
  placeholder?: string;
  clearSearchLabel?: string;
  query: string;
  onQuery: (value: string) => void;
  onClearQuery: () => void;
  categoryLabel?: string;
  allCategoryLabel?: string;
  categoryOptions: readonly { id: string; label: string; count: number }[];
  totalMatchedCount: number;
  category: string;
  onCategory: (value: string) => void;
  showSearch: boolean;
  showCategory: boolean;
};

/** Progressive folded search and/or native select filter bar for ClubList sections. */
export function ClubListFilterBar({
  searchRef,
  selectRef,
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
  showSearch,
  showCategory,
}: BarProps) {
  const searchId = useId();
  const categoryId = useId();
  const twoCols = showSearch && showCategory;

  return (
    <div
      role={showSearch ? "search" : undefined}
      aria-label={showSearch ? searchLabel : undefined}
      className={cn("grid w-full gap-sm", twoCols ? "sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]" : undefined)}
    >
      {showSearch && searchLabel ? (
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
                aria-label={clearSearchLabel ?? "Clear search"}
                onClick={onClearQuery}
                className="absolute right-0.5 top-1/2 grid min-h-11 min-w-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
              >
                <X size={20} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {showCategory && categoryLabel ? (
        <div className="grid gap-xs">
          <label htmlFor={categoryId} className="text-control font-medium">{categoryLabel}</label>
          <SelectField
            ref={selectRef}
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
  );
}

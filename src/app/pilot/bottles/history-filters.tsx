"use client";

import { Search, X } from "lucide-react";
import { useId, type RefObject } from "react";

import { SelectField } from "@/components/terroir-ui/select-field";
import { ENTRY_SOURCES, type HistoryEntry } from "@/domains/pilot/bottles/port";
import { foldSearchText } from "@/lib/pilot/fold-search-text";
import { cn } from "@/lib/utils";

import { INPUT } from "../setup/setup-api";
import { earlierWords, entryWords, SOURCE_WORDS } from "./history-words";

export const HISTORY_FILTER_MIN_ROWS = 2;

export type HistoryCategoryFilter = "all" | "active" | "owner" | "service" | "storage";
export type HistoryOrder = "oldest" | "newest";

export type IndexedHistoryEntry = {
  entry: HistoryEntry;
  isOver: boolean;
  isOwner: boolean;
  isService: boolean;
  isStorage: boolean;
  haystack: string;
};

export type HistoryFilterCounts = {
  all: number;
  active: number;
  owner: number;
  service: number;
  storage: number;
};

const SERVICE_KINDS = new Set<HistoryEntry["kind"]>(["open", "pour", "waste", "undo", "close", "count"]);
const STORAGE_KINDS = new Set<HistoryEntry["kind"]>(["added", "move", "placed", "left", "take_out", "put_back", "year"]);
const CATEGORY_VALUES: readonly HistoryCategoryFilter[] = ["all", "active", "owner", "service", "storage"];
const isCategory = (value: string): value is HistoryCategoryFilter => CATEGORY_VALUES.some((item) => item === value);
const isOrder = (value: string): value is HistoryOrder => value === "oldest" || value === "newest";

export function isHistoryEntryOver(entry: HistoryEntry): boolean {
  return (entry.kind === "claim" && entry.takenBackAt !== null) || ("undone" in entry && entry.undone);
}

/** Precomputes folded search haystacks and category flags once per loaded history read. */
export function indexHistoryEntries(rows: readonly HistoryEntry[]): IndexedHistoryEntry[] {
  return rows.map((entry) => {
    const { title, date, details } = entryWords(entry);
    const source = SOURCE_WORDS[ENTRY_SOURCES[entry.kind]];
    const earlier = entry.kind === "claim" ? entry.earlier.map(earlierWords).join(" ") : "";
    return {
      entry,
      isOver: isHistoryEntryOver(entry),
      isOwner: ENTRY_SOURCES[entry.kind] === "owner",
      isService: SERVICE_KINDS.has(entry.kind),
      isStorage: STORAGE_KINDS.has(entry.kind),
      haystack: foldSearchText(`${title} ${date} ${details.join(" ")} ${source} ${earlier}`),
    };
  });
}

export function matchHistorySearch(
  indexed: readonly IndexedHistoryEntry[],
  query: string,
): IndexedHistoryEntry[] {
  const terms = foldSearchText(query.trim()).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((item) => terms.every((term) => item.haystack.includes(term)));
}

export function countHistoryCategories(entries: readonly IndexedHistoryEntry[]): HistoryFilterCounts {
  let active = 0;
  let owner = 0;
  let service = 0;
  let storage = 0;
  for (const item of entries) {
    if (!item.isOver) active += 1;
    if (item.isOwner) owner += 1;
    if (item.isService) service += 1;
    if (item.isStorage) storage += 1;
  }
  return { all: entries.length, active, owner, service, storage };
}

export function selectHistoryEntries(
  searchMatched: readonly IndexedHistoryEntry[],
  category: HistoryCategoryFilter,
  order: HistoryOrder,
): HistoryEntry[] {
  const filtered = category === "all"
    ? searchMatched
    : searchMatched.filter((item) => {
      switch (category) {
        case "active": return !item.isOver;
        case "owner": return item.isOwner;
        case "service": return item.isService;
        case "storage": return item.isStorage;
      }
    });
  const list = filtered.map((item) => item.entry);
  return order === "newest" ? list.reverse() : list;
}

type CategoryOption = { id: Exclude<HistoryCategoryFilter, "all">; label: string; count: number };

type Props = {
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (value: string) => void;
  onClearQuery: () => void;
  category: HistoryCategoryFilter;
  onCategory: (value: HistoryCategoryFilter) => void;
  showCategory: boolean;
  categoryOptions: readonly CategoryOption[];
  totalMatchedCount: number;
  order: HistoryOrder;
  onOrder: (value: HistoryOrder) => void;
};

/** Progressive search, category filter, and chronological order controls for BottleHistory. */
export function HistoryFilterBar({
  searchRef,
  query,
  onQuery,
  onClearQuery,
  category,
  onCategory,
  showCategory,
  categoryOptions,
  totalMatchedCount,
  order,
  onOrder,
}: Props) {
  const searchId = useId();
  const categoryId = useId();
  const orderId = useId();

  return (
    <div role="search" aria-label="Search bottle history" className="my-md grid w-full gap-sm">
      <div className="grid gap-xs">
        <label htmlFor={searchId} className="text-control font-medium">Search loaded lines</label>
        <div className="relative">
          <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-soft" />
          <input
            ref={searchRef}
            id={searchId}
            type="search"
            maxLength={160}
            autoComplete="off"
            enterKeyHint="search"
            placeholder="Action, place, note or date"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            className={cn(INPUT, "mt-0 pl-10 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear history search"
              onClick={onClearQuery}
              className="absolute right-0.5 top-1/2 grid min-h-11 min-w-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
            >
              <X size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <div className={cn("grid gap-sm", showCategory ? "sm:grid-cols-2" : undefined)}>
        {showCategory ? (
          <div className="grid gap-xs">
            <label htmlFor={categoryId} className="text-control font-medium">Filter lines</label>
            <SelectField
              id={categoryId}
              className={cn(INPUT, "mt-0")}
              value={category}
              onChange={(event) => {
                if (isCategory(event.target.value)) onCategory(event.target.value);
              }}
            >
              <option value="all">All lines ({totalMatchedCount})</option>
              {categoryOptions.map((option) => (
                <option key={option.id} value={option.id}>{option.label} ({option.count})</option>
              ))}
            </SelectField>
          </div>
        ) : null}

        <div className="grid gap-xs">
          <label htmlFor={orderId} className="text-control font-medium">Order</label>
          <SelectField
            id={orderId}
            className={cn(INPUT, "mt-0")}
            value={order}
            onChange={(event) => {
              if (isOrder(event.target.value)) onOrder(event.target.value);
            }}
          >
            <option value="oldest">Oldest first</option>
            <option value="newest">Newest first</option>
          </SelectField>
        </div>
      </div>
    </div>
  );
}

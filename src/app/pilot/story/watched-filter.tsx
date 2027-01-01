"use client";

import { Search, X } from "lucide-react";
import { useEffect, useRef, type RefObject } from "react";

import type { StoryRead } from "@/domains/pilot/story/port";
import { cn } from "@/lib/utils";
import { INPUT } from "../setup/setup-api";

export type WatchedRow = StoryRead<"watched">["rows"][number];

function matchesQuery(row: WatchedRow, needle: string): boolean {
  if (!needle) return true;
  if (row.wine === null) return "hidden".includes(needle);
  const label = `${row.wine.producer} ${row.wine.name}`.toLowerCase();
  return label.includes(needle);
}

/** Filters watched wine rows by search query and optional "with new" flag. */
export function filterWatched(rows: readonly WatchedRow[], query: string, onlyNew: boolean): WatchedRow[] {
  const needle = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (onlyNew && row.watch.newCount === 0) return false;
    return matchesQuery(row, needle);
  });
}

const chip = (active: boolean) => cn(
  "inline-flex min-h-11 items-center rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse"
    : "border-edge bg-surface text-ink hover:border-ink",
);

type Props = {
  rows: readonly WatchedRow[];
  inputRef: RefObject<HTMLInputElement | null>;
  fallbackFocus: RefObject<HTMLElement | null>;
  query: string;
  onQuery: (value: string) => void;
  onlyNew: boolean;
  onOnlyNew: (value: boolean) => void;
  shown: number;
};

/** Search input and "With new" quick filter for a member's watched wines. */
export function WatchedFilterBar({ rows, inputRef, fallbackFocus, query, onQuery, onlyNew, onOnlyNew, shown }: Props) {
  const needle = query.trim().toLowerCase();
  const matchingQuery = rows.filter((row) => matchesQuery(row, needle));
  const freshCount = matchingQuery.filter((row) => row.watch.newCount > 0).length;
  const hasFilter = needle !== "" || onlyNew;
  const showBar = rows.length > 1 || hasFilter;
  const showToggle = (freshCount > 0 && freshCount < matchingQuery.length) || onlyNew;

  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    if (document.activeElement === null || document.activeElement === document.body) {
      (inputRef.current ?? fallbackFocus.current)?.focus({ preventScroll: true });
    }
  }, [showBar, showToggle, onlyNew, query, inputRef, fallbackFocus]);

  if (!showBar) return null;

  function setScope(nextOnlyNew: boolean) {
    const barWillHide = rows.length <= 1 && needle === "" && !nextOnlyNew;
    const toggleWillHide = !nextOnlyNew && (freshCount === 0 || freshCount === matchingQuery.length);
    if (barWillHide || toggleWillHide) restoreFocus.current = true;
    onOnlyNew(nextOnlyNew);
  }

  function clearSearch() {
    if (rows.length <= 1 && !onlyNew) restoreFocus.current = true;
    onQuery("");
    (rows.length > 1 || onlyNew ? inputRef.current : fallbackFocus.current)?.focus({ preventScroll: true });
  }

  const statusText = hasFilter
    ? `Showing ${shown} of ${rows.length} watched ${rows.length === 1 ? "wine" : "wines"}.`
    : "";

  return (
    <div role="search" aria-label="Filter watched wines" className="grid gap-sm">
      <div className="relative">
        <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-ink-soft" />
        <input
          ref={inputRef}
          type="text"
          aria-label="Filter watched wines"
          placeholder="Search watched wines by producer or name"
          autoComplete="off"
          enterKeyHint="search"
          maxLength={120}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          className={cn(INPUT, "mt-0 pl-10", query ? "pr-12" : "")}
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear watched wine search"
            onClick={clearSearch}
            className="absolute right-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
          >
            <X size={20} strokeWidth={2} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {showToggle ? (
        <div role="group" aria-label="Watched wine updates" className="flex flex-wrap gap-xs">
          <button type="button" aria-pressed={!onlyNew} onClick={() => setScope(false)} className={chip(!onlyNew)}>
            All ({matchingQuery.length})
          </button>
          <button type="button" aria-pressed={onlyNew} onClick={() => setScope(true)} className={chip(onlyNew)}>
            With new ({freshCount})
          </button>
        </div>
      ) : null}
      {/* Kept in the accessibility tree before the first filter interaction via sr-only instead of display:none. */}
      <p aria-live="polite" aria-atomic="true" className={statusText ? "text-body-sm text-ink-soft" : "sr-only"}>
        {statusText}
      </p>
    </div>
  );
}

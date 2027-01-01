"use client";

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { ClubCard } from "@/domains/pilot/clubs/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { guarded } from "@/lib/pilot/guarded-link";

import { photoSource } from "../media/photo";
import { Moved } from "../safety/settled-press";
import {
  CLUB_LIST_FILTER_MIN_ROWS,
  ClubListFilterBar,
  countClubCategories,
  filterClubRowsByCategory,
  indexClubRows,
  matchClubSearch,
  type ClubListFilterConfig,
} from "./club-list-filters";
import { ClubsProblem } from "./clubs-reader";
import { aboutCard, clubHref } from "./clubs-words";
import { useMayGoOn } from "./last-press";
import type { ReadProblem } from "./use-clubs-read";

/** What `useClubsRead` answers for a list. */
export type Paged<Row> = { value: { rows: readonly Row[]; next: string | null } | null; problem: ReadProblem | null; busy: boolean; read: (more?: "more") => Promise<void> };

/** The rows of a list and the way to more of them. A keyboard or a screen reader goes on at the first row that a press brought. */
export function ClubList<Row>({ list: { value, problem, busy, read }, keyOf, more, filter, children }: {
  list: Paged<Row>; keyOf: (row: Row) => string; /** The words of the button. */ more: string;
  /** Optional progressive search and/or category filter over loaded rows. */ filter?: ClubListFilterConfig<Row>;
  children: (row: Row) => ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const had = useRef<number | null>(null);
  const beforeMore = useRef<ReadonlySet<string> | null>(null);
  const restoreFocus = useRef(false);
  const filterHadFocus = useRef(false);
  const mayGoOn = useMayGoOn();
  const moved = useContext(Moved);

  const [internalQuery, setInternalQuery] = useState("");
  const [internalCategory, setInternalCategory] = useState("all");
  const [suppressMoreFocus, setSuppressMoreFocus] = useState(false);
  const query = filter?.query ?? internalQuery;
  const setQuery = filter?.onQuery ?? setInternalQuery;
  const category = filter?.category ?? internalCategory;
  const setCategory = filter?.onCategory ?? setInternalCategory;

  const loadedRows = useMemo(() => value?.rows ?? [], [value]);
  const count = loadedRows.length;
  const hasSearch = Boolean(filter?.searchLabel && filter?.textOf);
  const indexed = useMemo(
    () => (filter ? indexClubRows(loadedRows, keyOf, filter.textOf) : []),
    [filter, loadedRows, keyOf],
  );
  const searchMatched = useMemo(
    () => (filter && hasSearch ? matchClubSearch(indexed, query) : indexed),
    [filter, hasSearch, indexed, query],
  );
  const totalCategoryCounts = useMemo(
    () => (filter?.categories ? countClubCategories(indexed, filter.categories) : {}),
    [filter, indexed],
  );
  const matchedCategoryCounts = useMemo(
    () => (filter?.categories ? countClubCategories(searchMatched, filter.categories) : {}),
    [filter, searchMatched],
  );
  const visibleEntries = useMemo(
    () => (filter ? filterClubRowsByCategory(searchMatched, category, filter.categories) : []),
    [filter, searchMatched, category],
  );
  const visibleRows = useMemo(
    () => (filter ? visibleEntries.map((entry) => entry.row) : loadedRows),
    [filter, visibleEntries, loadedRows],
  );

  const visibleKeys = useMemo(
    () => new Set(visibleEntries.map((entry) => entry.key)),
    [visibleEntries],
  );
  const preserveHidden = Boolean(filter?.preserveHiddenRows);
  const renderedRows = preserveHidden ? loadedRows : visibleRows;
  const firstVisibleKey = visibleRows.length > 0 ? keyOf(visibleRows[0]) : null;
  const hasQuery = query.trim().length > 0;
  const minRows = filter?.minRows ?? CLUB_LIST_FILTER_MIN_ROWS;
  const hasActiveFilter = Boolean(filter) && ((hasSearch && query !== "") || category !== "all");
  const showSearch = Boolean(filter && hasSearch) && value !== null && (count >= minRows || query !== "");
  const presentCategories = useMemo(
    () => (filter?.categories ?? []).filter((choice) => (totalCategoryCounts[choice.id] ?? 0) > 0 || category === choice.id),
    [filter, totalCategoryCounts, category],
  );
  const showCategory = Boolean(filter?.categories?.length) && value !== null
    && ((count >= minRows && presentCategories.length >= 2) || category !== "all");
  const showControls = showSearch || showCategory;
  const categoryOptions = useMemo(
    () => presentCategories.map((choice) => ({ id: choice.id, label: choice.label, count: matchedCategoryCounts[choice.id] ?? 0 })),
    [presentCategories, matchedCategoryCounts],
  );

  useLayoutEffect(() => {
    if (filter) moved();
  }, [moved, filter, query, category, visibleRows.length]);

  const wasVisible = useRef({ controls: showControls, search: showSearch, category: showCategory });
  useEffect(() => {
    const next = { controls: showControls, search: showSearch, category: showCategory };
    const prev = wasVisible.current;
    wasVisible.current = next;
    const anyCollapsed = (prev.controls && !next.controls) || (prev.search && !next.search) || (prev.category && !next.category);
    const localHeading = wrap.current?.parentElement?.querySelector<HTMLElement>(":scope > h3, :scope > h2") ?? null;
    const sectionHeading = localHeading ?? wrap.current?.closest("section")?.querySelector<HTMLElement>("h2, h3") ?? null;
    if (restoreFocus.current) {
      restoreFocus.current = false;
      filterHadFocus.current = false;
      (searchRef.current ?? selectRef.current ?? sectionHeading)?.focus();
    } else if (anyCollapsed) {
      const shouldRestore = filterHadFocus.current;
      if (!next.controls) filterHadFocus.current = false;
      const at = document.activeElement;
      if (shouldRestore && (!at || at === document.body)) {
        ((next.search ? searchRef.current : null) ?? (next.category ? selectRef.current : null) ?? sectionHeading)?.focus();
      }
    }
  }, [showControls, showSearch, showCategory, query, category]);

  useEffect(() => {
    if (busy) return;
    if (beforeMore.current !== null) {
      const prev = beforeMore.current;
      beforeMore.current = null;
      if (problem?.ofMore) return;
      const firstNewEntry = visibleEntries.find((entry) => !prev.has(entry.key));
      const lastVisibleEntry = visibleEntries.at(-1);
      const itemByKey = (key: string | undefined) => {
        if (key === undefined) return null;
        const idx = renderedRows.findIndex((row) => keyOf(row) === key);
        return idx >= 0 ? (list.current?.children[idx] as HTMLElement | undefined) ?? null : null;
      };
      const target = firstNewEntry
        ? itemByKey(firstNewEntry.key)
        : value?.next
          ? button.current
          : lastVisibleEntry
            ? itemByKey(lastVisibleEntry.key)
            : (searchRef.current ?? selectRef.current ?? wrap.current?.parentElement?.querySelector<HTMLElement>(":scope > h3, :scope > h2") ?? wrap.current?.closest("section")?.querySelector<HTMLElement>("h2, h3") ?? null);
      if (target && mayGoOn(target, button.current)) target.focus({ preventScroll: Boolean(firstNewEntry) || Boolean(value?.next) });
      return;
    }
    if (had.current === null) return;
    // Without a new row the button is back: the whole list was read again meanwhile.
    const first = (list.current?.children[had.current] as HTMLElement | undefined) ?? button.current;
    had.current = null;
    // Somebody may have gone on elsewhere while it was read.
    if (mayGoOn(first, button.current)) first?.focus({ preventScroll: true });
  }, [busy, count, visibleEntries, renderedRows, keyOf, value?.next, problem?.ofMore, mayGoOn]);

  if (value === null || (count === 0 && !hasActiveFilter)) return null;

  const readMore = () => {
    setSuppressMoreFocus(false);
    if (hasActiveFilter) beforeMore.current = new Set(visibleEntries.map((entry) => entry.key));
    else had.current = count;
    void read("more");
  };
  const clearQuery = () => { restoreFocus.current = true; setQuery(""); };
  const clearAll = () => { restoreFocus.current = true; setQuery(""); setCategory("all"); };

  const filterPhrase = category === "all" ? "this search" : hasQuery ? "these filters" : "this filter";
  const canRetryMore = problem?.ofMore === true && (problem.code === "unknown" || problem.code === ACCOUNT_CHANGED);
  const emptyFiltered = !filter ? ""
    : count === 0 ? `No ${filter.plural} are loaded right now.`
    : canRetryMore
      ? `No loaded ${filter.singular} matches ${filterPhrase}. Try again below to load more, or clear filters.`
      : problem?.ofMore
        ? `No loaded ${filter.singular} matches ${filterPhrase}.`
        : value.next
          ? `No loaded ${filter.singular} matches ${filterPhrase}. Use “${more}” below to check more, or clear filters.`
          : `No loaded ${filter.singular} matches ${filterPhrase}.`;
  const liveFilterStatus = !hasActiveFilter || !filter ? ""
    : visibleRows.length === 0 ? emptyFiltered
    : `Showing ${visibleRows.length} of ${count} loaded ${count === 1 ? filter.singular : filter.plural}`;
  const clearLabel = category === "all" ? "Clear search" : "Clear filters";

  return (
    <div ref={wrap} className="mt-sm grid justify-items-start gap-sm">
      {filter ? <p aria-live="polite" aria-atomic="true" className="sr-only">{liveFilterStatus}</p> : null}
      {showControls && filter ? (
        <div
          className="w-full"
          onFocusCapture={() => {
            filterHadFocus.current = true;
            if (!problem?.ofMore) setSuppressMoreFocus(true);
            filter.onFilterFocusChange?.(true);
          }}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              filterHadFocus.current = false;
              if (!problem?.ofMore) setSuppressMoreFocus(false);
              filter.onFilterFocusChange?.(false);
            }
          }}
        >
          <ClubListFilterBar
            searchRef={searchRef}
            selectRef={selectRef}
            searchLabel={filter.searchLabel}
            placeholder={filter.placeholder}
            clearSearchLabel={filter.clearSearchLabel}
            query={query}
            onQuery={setQuery}
            onClearQuery={clearQuery}
            categoryLabel={filter.categoryLabel}
            allCategoryLabel={filter.allCategoryLabel}
            categoryOptions={categoryOptions}
            totalMatchedCount={searchMatched.length}
            category={category}
            onCategory={setCategory}
            showSearch={showSearch}
            showCategory={showCategory}
          />
        </div>
      ) : null}
      {liveFilterStatus && visibleRows.length > 0 ? (
        <p aria-hidden="true" className="text-body-sm text-ink-soft">{liveFilterStatus}</p>
      ) : null}
      {visibleRows.length > 0 || (preserveHidden && loadedRows.length > 0) ? (
        <ul ref={list} hidden={visibleRows.length === 0} className="w-full">
          {renderedRows.map((row) => {
            const key = keyOf(row);
            const isVisible = !filter || visibleKeys.has(key);
            return (
              <li
                key={key}
                hidden={!isVisible}
                tabIndex={-1}
                className={key === firstVisibleKey ? "py-xs text-control focus-ring" : "border-t border-rule py-xs text-control focus-ring"}
              >
                {children(row)}
              </li>
            );
          })}
        </ul>
      ) : null}
      {visibleRows.length === 0 && hasActiveFilter ? (
        <div className="flex w-full flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
          <p className="text-control text-ink-soft">{emptyFiltered}</p>
          <PressButton size="sm" onClick={clearAll}>{clearLabel}</PressButton>
        </div>
      ) : null}
      {problem?.ofMore ? <ClubsProblem problem={problem} onRetry={readMore} pressed={!suppressMoreFocus} /> : value.next ? <PressButton ref={button} busy={busy} onClick={readMore}>{more}</PressButton> : null}
    </div>
  );
}

/** One club as a link to its page. */
export function ClubLink({ club, note }: { club: ClubCard; note?: string }) {
  const href = clubHref(club.clubId);
  return (
    <Link href={href} onClick={guarded(href)} className="flex min-h-14 items-center gap-md rounded-md py-xs focus-ring">
      {club.photo ? (
        <Image unoptimized src={photoSource(club.photo.mediaId)} alt="" width={56} height={56} referrerPolicy="no-referrer" className="size-14 shrink-0 rounded-md bg-surface-sunken object-cover" />
      ) : null}
      <span className="min-w-0">
        {/* The block runs as our words do, so a name in another script starts at the same edge. */}
        <span className="block text-body-lg font-semibold wrap-anywhere"><bdi>{club.name}</bdi></span>
        <span className="block text-ink-soft wrap-anywhere">{aboutCard(club)}</span>
        {note ? <span className="block font-medium">{note}</span> : null}
      </span>
    </Link>
  );
}

"use client";

import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { CARD } from "../setup/setup-api";
import { focusIsFree } from "./free-focus";
import { mayPass } from "./safety-api";
import {
  countSafetyCategories,
  filterSafetyByCategory,
  indexSafetyRows,
  matchSafetySearch,
  SAFETY_FILTER_MIN_ROWS,
  SafetyFilterBar,
  type SafetyListFilterConfig,
} from "./safety-filters";
import { SheetProblem } from "./safety-sheet";
import styles from "./safety.module.css";
import { Moved } from "./settled-press";
import { rowKey, type SafetyPages } from "./use-safety-pages";

/** One titled list of the Safety page: loading, empty, failed, optional search/filter, and the older rows. */
export function SafetyList<Row extends Parameters<typeof rowKey>[0]>({ title, about, empty, older, list, heading, status, change, filter, problemFor, children }: {
  title: string; about?: string; empty: string; /** The words of the button that reads further. */ older: string;
  list: SafetyPages<Row>; heading?: Ref<HTMLHeadingElement>;
  /** What was just done here. */ status?: string; /** Another value when something in the rows moves what is on them. */ change?: string;
  /** Optional progressive search and category filter over loaded rows. */ filter?: SafetyListFilterConfig<Row>;
  /** An active row-level problem that should surface at section level if its row is currently filtered out. */ problemFor?: { key: string; words: string } | null;
  children: (row: Row) => ReactNode;
}) {
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const filterHadFocus = useRef(false);
  const restoreFocus = useRef(false);
  const beforeOlder = useRef<ReadonlySet<string> | null>(null);
  const [internalQuery, setInternalQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [secondaryCategory, setSecondaryCategory] = useState("all");
  const query = filter?.query ?? internalQuery;
  const setQuery = filter?.onQuery ?? setInternalQuery;
  /** Older rows were asked for and the answer is here, with the first row it brought. */
  const [answered, setAnswered] = useState<{ first: string | null } | null>(null);
  const { rows, more, task, problem, read } = list;
  const moved = useContext(Moved);

  const loadedRows = useMemo(() => rows ?? [], [rows]);
  const indexed = useMemo(
    () => (filter ? indexSafetyRows(loadedRows, rowKey, filter.textOf) : []),
    [filter, loadedRows],
  );
  const searchMatched = useMemo(
    () => (filter ? matchSafetySearch(indexed, query) : []),
    [filter, indexed, query],
  );
  const totalCategoryCounts = useMemo(
    () => (filter?.categories ? countSafetyCategories(indexed, filter.categories) : {}),
    [filter, indexed],
  );
  const totalSecondaryCounts = useMemo(
    () => (filter?.secondaryCategories ? countSafetyCategories(indexed, filter.secondaryCategories) : {}),
    [filter, indexed],
  );
  const categoryMatched = useMemo(
    () => (filter ? filterSafetyByCategory(searchMatched, category, filter.categories) : []),
    [filter, searchMatched, category],
  );
  const secondaryMatched = useMemo(
    () => (filter ? filterSafetyByCategory(searchMatched, secondaryCategory, filter.secondaryCategories) : []),
    [filter, searchMatched, secondaryCategory],
  );
  const matchedCategoryCounts = useMemo(
    () => (filter?.categories ? countSafetyCategories(secondaryMatched, filter.categories) : {}),
    [filter, secondaryMatched],
  );
  const matchedSecondaryCounts = useMemo(
    () => (filter?.secondaryCategories ? countSafetyCategories(categoryMatched, filter.secondaryCategories) : {}),
    [filter, categoryMatched],
  );
  const visibleEntries = useMemo(
    () => (filter ? filterSafetyByCategory(categoryMatched, secondaryCategory, filter.secondaryCategories) : []),
    [filter, categoryMatched, secondaryCategory],
  );
  const visibleRows = useMemo(
    () => (filter ? visibleEntries.map((entry) => entry.row) : loadedRows),
    [filter, visibleEntries, loadedRows],
  );

  const hasQuery = query.trim().length > 0;
  const hasActiveFilter = Boolean(filter) && (query !== "" || category !== "all" || secondaryCategory !== "all");
  const showControls = Boolean(filter) && rows !== null && (loadedRows.length >= SAFETY_FILTER_MIN_ROWS || hasActiveFilter);
  const presentCategories = useMemo(
    () => (filter?.categories ?? []).filter((choice) => (totalCategoryCounts[choice.id] ?? 0) > 0 || category === choice.id),
    [filter, totalCategoryCounts, category],
  );
  const presentSecondaryCategories = useMemo(
    () => (filter?.secondaryCategories ?? []).filter((choice) => (totalSecondaryCounts[choice.id] ?? 0) > 0 || secondaryCategory === choice.id),
    [filter, totalSecondaryCounts, secondaryCategory],
  );
  const showCategory = showControls && Boolean(filter?.categories?.length) && (presentCategories.length >= 2 || category !== "all");
  const showSecondaryCategory = showControls && Boolean(filter?.secondaryCategories?.length) && (presentSecondaryCategories.length >= 2 || secondaryCategory !== "all");
  const categoryOptions = useMemo(
    () => presentCategories.map((choice) => ({ id: choice.id, label: choice.label, count: matchedCategoryCounts[choice.id] ?? 0 })),
    [presentCategories, matchedCategoryCounts],
  );
  const secondaryCategoryOptions = useMemo(
    () => presentSecondaryCategories.map((choice) => ({ id: choice.id, label: choice.label, count: matchedSecondaryCounts[choice.id] ?? 0 })),
    [presentSecondaryCategories, matchedSecondaryCounts],
  );

  // What comes and goes here brings another button under the finger, in the lists below it too. A list that was read again
  // and is the same moves nothing.
  const drawn = JSON.stringify(rows);
  useLayoutEffect(() => { moved(); }, [moved, drawn, more, problem, status, change, query, category, secondaryCategory]);

  const wasVisible = useRef({ controls: showControls, category: showCategory, secondary: showSecondaryCategory });
  useEffect(() => {
    const next = { controls: showControls, category: showCategory, secondary: showSecondaryCategory };
    const prev = wasVisible.current;
    wasVisible.current = next;
    const anyCollapsed = (prev.controls && !next.controls) || (prev.category && !next.category) || (prev.secondary && !next.secondary);
    if (restoreFocus.current) {
      restoreFocus.current = false;
      filterHadFocus.current = false;
      (searchRef.current ?? section.current?.querySelector<HTMLElement>("h2"))?.focus();
    } else if (anyCollapsed) {
      const shouldRestore = filterHadFocus.current;
      if (!next.controls) filterHadFocus.current = false;
      const at = document.activeElement;
      if (shouldRestore && (!at || at === document.body)) {
        ((next.controls ? searchRef.current : null) ?? section.current?.querySelector<HTMLElement>("h2"))?.focus();
      }
    }
  }, [showControls, showCategory, showSecondaryCategory, query, category, secondaryCategory]);

  // The button that was pressed may be gone, so the reader goes on at the first row it brought, which is where the button was.
  // Without one they go on at what can be pressed now, or at the last row.
  useEffect(() => {
    if (answered === null) return;
    const prevVisible = beforeOlder.current;
    beforeOlder.current = null;
    if (!focusIsFree(button.current, section.current)) return;
    const rowsNow = [...(section.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const first = prevVisible
      ? rowsNow.find((row) => row.dataset.row !== undefined && !prevVisible.has(row.dataset.row))
      : rowsNow.find((row) => row.dataset.row === answered.first);
    const places = [
      first,
      retry.current,
      button.current,
      rowsNow[rowsNow.length - 1],
      prevVisible ? searchRef.current : null,
      section.current?.querySelector<HTMLElement>("h2"),
    ];
    for (const place of places) {
      place?.focus({ preventScroll: true });
      if (place && document.activeElement === place) return;
    }
  }, [answered]);

  function handleQuery(nextQuery: string) {
    setQuery(nextQuery);
  }

  function handleCategory(nextCategory: string) {
    setCategory(nextCategory);
  }

  function handleSecondaryCategory(nextSecondary: string) {
    setSecondaryCategory(nextSecondary);
  }

  function clearQuery() {
    restoreFocus.current = true;
    setQuery("");
  }

  function clearAll() {
    restoreFocus.current = true;
    setQuery("");
    setCategory("all");
    setSecondaryCategory("all");
  }

  async function readOlder() {
    beforeOlder.current = hasActiveFilter ? new Set(visibleEntries.map((entry) => entry.key)) : null;
    const first = await read("older");
    setAnswered({ first: first && rowKey(first) });
  }

  const offscreenProblem = problemFor && !visibleRows.some((row) => rowKey(row) === problemFor.key) ? problemFor.words : null;
  const hasCategorySelection = category !== "all" || secondaryCategory !== "all";
  const activeFilterCount = (hasQuery ? 1 : 0) + (category !== "all" ? 1 : 0) + (secondaryCategory !== "all" ? 1 : 0);
  const filterPhrase = !hasCategorySelection ? "this search" : activeFilterCount > 1 ? "these filters" : "this filter";
  const moreWord = filter?.moreWord ?? "earlier ones";
  const canRetry = problem !== null && mayPass(problem.code);
  const emptyFiltered = !filter ? ""
    : loadedRows.length === 0 ? empty
    : problem !== null
      ? canRetry
        ? problem.task === "older"
          ? `No loaded ${filter.singular} matches ${filterPhrase}. Try again below to load ${moreWord}, or clear filters.`
          : `No loaded ${filter.singular} matches ${filterPhrase}. Try again below to refresh, or clear filters.`
        : `No loaded ${filter.singular} matches ${filterPhrase}.`
      : more
        ? `No loaded ${filter.singular} matches ${filterPhrase}. Use “${older}” below to check ${moreWord}, or clear filters.`
        : `No loaded ${filter.singular} matches ${filterPhrase}.`;
  const liveFilterStatus = !hasActiveFilter || !filter || rows === null ? ""
    : visibleRows.length === 0 ? emptyFiltered
    : `Showing ${visibleRows.length} of ${loadedRows.length} loaded ${loadedRows.length === 1 ? filter.singular : filter.plural}`;
  const clearButtonLabel = !hasCategorySelection ? "Clear search" : "Clear filters";

  return (
    <section ref={section} aria-labelledby={id} className={CARD}>
      <h2 id={id} ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">{title}</h2>
      {about ? <p className="mt-xs text-control text-ink-soft">{about}</p> : null}
      <p role="status" className="text-control empty:hidden mt-sm">{status || (rows === null && task !== null ? "Loading…" : "")}</p>
      {offscreenProblem ? <div className="mt-sm"><SheetProblem>{offscreenProblem}</SheetProblem></div> : null}
      {filter ? <p aria-live="polite" aria-atomic="true" className="sr-only">{liveFilterStatus}</p> : null}
      {showControls && filter ? (
        <div
          onFocusCapture={() => { filterHadFocus.current = true; }}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) filterHadFocus.current = false;
          }}
        >
          <SafetyFilterBar
            searchRef={searchRef}
            searchLabel={filter.searchLabel}
            placeholder={filter.placeholder}
            clearSearchLabel={filter.clearSearchLabel}
            query={query}
            onQuery={handleQuery}
            onClearQuery={clearQuery}
            categoryLabel={filter.categoryLabel}
            allCategoryLabel={filter.allCategoryLabel}
            categoryOptions={categoryOptions}
            totalCategoryMatchedCount={secondaryMatched.length}
            category={category}
            onCategory={handleCategory}
            showCategory={showCategory}
            secondaryCategoryLabel={filter.secondaryCategoryLabel}
            allSecondaryCategoryLabel={filter.allSecondaryCategoryLabel}
            secondaryCategoryOptions={secondaryCategoryOptions}
            totalSecondaryMatchedCount={categoryMatched.length}
            secondaryCategory={secondaryCategory}
            onSecondaryCategory={handleSecondaryCategory}
            showSecondaryCategory={showSecondaryCategory}
          />
        </div>
      ) : null}
      {liveFilterStatus && visibleRows.length > 0 ? (
        <p aria-hidden="true" className="mt-sm text-body-sm text-ink-soft">{liveFilterStatus}</p>
      ) : null}
      {rows && visibleRows.length > 0 ? (
        <ul className="mt-sm">
          {visibleRows.map((row) => <li key={rowKey(row)} data-row={rowKey(row)} tabIndex={-1} className="border-t border-rule py-sm text-control focus-ring">{children(row)}</li>)}
        </ul>
      ) : rows && hasActiveFilter && loadedRows.length > 0 ? (
        <div className="mt-sm flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
          <p className="text-control text-ink-soft">{emptyFiltered}</p>
          <PressButton size="sm" onClick={clearAll}>{clearButtonLabel}</PressButton>
        </div>
      ) : rows && !more ? <p className="mt-sm text-control">{empty}</p> : null}
      {problem ? (
        <div className="mt-sm grid justify-items-start gap-sm">
          <p role="alert" className={`${styles.problem} text-control`}>{problem.words}</p>
          {!mayPass(problem.code) ? null : (
            <PressButton
              ref={retry}
              onClick={() => {
                if (problem.task === "older") return void readOlder();
                // This button goes while the list is read.
                section.current?.querySelector("h2")?.focus({ preventScroll: true });
                void read("all");
              }}
            >
              Try again
            </PressButton>
          )}
        </div>
      ) : more ? <PressButton ref={button} className="mt-sm" busy={task === "older"} disabled={task !== null} onClick={() => void readOlder()}>{older}</PressButton> : null}
    </section>
  );
}

"use client";

import { Search, X } from "lucide-react";
import { useId, type RefObject } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { EventsRead } from "@/domains/pilot/clubs/port";
import { wineWords } from "@/domains/pilot/wines/port";
import { foldSearchText } from "@/lib/pilot/fold-search-text";
import { cn } from "@/lib/utils";

import { INPUT } from "../setup/setup-api";
import { dayWords } from "./events-words";

export const NOTES_FILTER_MIN_ROWS = 2;

export type MyNoteRow = EventsRead<"my_notes">["rows"][number];
export type NotesRatingFilter = "all" | "rated" | "unrated";
export type NotesSortOrder = "latest" | "highest" | "lowest";

export type IndexedMyNote = {
  note: MyNoteRow;
  index: number;
  isRated: boolean;
  haystack: string;
};

export type NotesRatingCounts = { all: number; rated: number; unrated: number };

const RATING_OPTIONS: readonly NotesRatingFilter[] = ["all", "rated", "unrated"];
const SORT_OPTIONS: readonly [NotesSortOrder, string][] = [
  ["latest", "Latest first"],
  ["highest", "Highest rated"],
  ["lowest", "Lowest rated"],
];
const isRatingFilter = (value: string): value is NotesRatingFilter =>
  RATING_OPTIONS.some((item) => item === value);
const isSortOrder = (value: string): value is NotesSortOrder =>
  SORT_OPTIONS.some(([order]) => order === value);

function searchTerms(query: string): string[] {
  return foldSearchText(query.trim()).split(/\s+/).filter(Boolean);
}

/** Precomputes folded search haystacks and rating flags once per loaded notes list. */
export function indexMyNotes(rows: readonly MyNoteRow[]): IndexedMyNote[] {
  return rows.map((note, index) => {
    const wineText = note.wine ? wineWords(note.wine) : "A wine that isn’t shown";
    const tastingText = note.title ?? "A tasting that a moderator took down";
    const dayText = dayWords(note.time.startsLocal);
    const starsText = note.halfStars !== null ? `${note.halfStars / 2} stars` : "";
    const wordsText = note.words ?? "";
    return {
      note,
      index,
      isRated: note.halfStars !== null,
      haystack: foldSearchText(`${wineText} ${tastingText} ${dayText} ${starsText} ${wordsText}`),
    };
  });
}

export function matchMyNotesSearch(indexed: readonly IndexedMyNote[], query: string): IndexedMyNote[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((entry) => terms.every((term) => entry.haystack.includes(term)));
}

export function countMyNotesRatings(searchMatched: readonly IndexedMyNote[]): NotesRatingCounts {
  let rated = 0;
  for (const entry of searchMatched) {
    if (entry.isRated) rated += 1;
  }
  return { all: searchMatched.length, rated, unrated: searchMatched.length - rated };
}

/** Filters by rating presence and sorts deterministically (unrated after rated on rating sorts). */
export function selectMyNotes(
  searchMatched: readonly IndexedMyNote[],
  ratingFilter: NotesRatingFilter,
  order: NotesSortOrder,
): MyNoteRow[] {
  const filtered = ratingFilter === "all"
    ? [...searchMatched]
    : searchMatched.filter((entry) => (ratingFilter === "rated" ? entry.isRated : !entry.isRated));
  if (order === "highest" || order === "lowest") {
    const dir = order === "highest" ? -1 : 1;
    filtered.sort((a, b) => {
      const aStars = a.note.halfStars;
      const bStars = b.note.halfStars;
      if (aStars === null && bStars === null) return a.index - b.index;
      if (aStars === null) return 1;
      if (bStars === null) return -1;
      return (aStars - bStars) * dir || a.index - b.index;
    });
  }
  return filtered.map((entry) => entry.note);
}

type Props = {
  searchRef: RefObject<HTMLInputElement | null>;
  ratingRef: RefObject<HTMLSelectElement | null>;
  sortRef: RefObject<HTMLSelectElement | null>;
  query: string;
  onQuery: (value: string) => void;
  onClearQuery: () => void;
  ratingFilter: NotesRatingFilter;
  onRatingFilter: (value: NotesRatingFilter) => void;
  showRatingFilter: boolean;
  counts: NotesRatingCounts;
  order: NotesSortOrder;
  onOrder: (value: NotesSortOrder) => void;
  showSort: boolean;
  hasActiveControls: boolean;
  hasMatches: boolean;
  onClearAll: () => void;
};

/** Search, rating filter, and sort controls for a member's loaded tasting notes. */
export function MyNotesFilters({
  searchRef,
  ratingRef,
  sortRef,
  query,
  onQuery,
  onClearQuery,
  ratingFilter,
  onRatingFilter,
  showRatingFilter,
  counts,
  order,
  onOrder,
  showSort,
  hasActiveControls,
  hasMatches,
  onClearAll,
}: Props) {
  const searchId = useId();
  const ratingId = useId();
  const sortId = useId();
  const selectCount = (showRatingFilter ? 1 : 0) + (showSort ? 1 : 0);

  return (
    <div role="search" aria-label="Search your loaded notes" className="mt-sm grid w-full gap-sm">
      <div className="grid gap-xs">
        <label htmlFor={searchId} className="text-control font-medium">Search your loaded notes</label>
        <div className="relative">
          <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-ink-soft" />
          <input
            ref={searchRef}
            id={searchId}
            type="search"
            maxLength={160}
            autoComplete="off"
            enterKeyHint="search"
            placeholder="Wine, tasting or note"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            className={cn(INPUT, "mt-0 pl-10 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear notes search"
              onClick={onClearQuery}
              className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
            >
              <X size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {selectCount > 0 ? (
        <div className={cn("grid gap-sm", selectCount === 2 ? "sm:grid-cols-2" : undefined)}>
          {showRatingFilter ? (
            <div className="grid gap-xs">
              <label htmlFor={ratingId} className="text-control font-medium">Filter notes</label>
              <SelectField
                ref={ratingRef}
                id={ratingId}
                className={cn(INPUT, "mt-0")}
                value={ratingFilter}
                onChange={(event) => {
                  if (isRatingFilter(event.target.value)) onRatingFilter(event.target.value);
                }}
              >
                <option value="all">All notes ({counts.all})</option>
                <option value="rated">Rated ({counts.rated})</option>
                <option value="unrated">Unrated ({counts.unrated})</option>
              </SelectField>
            </div>
          ) : null}

          {showSort ? (
            <div className="grid gap-xs">
              <label htmlFor={sortId} className="text-control font-medium">Sort notes</label>
              <SelectField
                ref={sortRef}
                id={sortId}
                className={cn(INPUT, "mt-0")}
                value={order}
                onChange={(event) => {
                  if (isSortOrder(event.target.value)) onOrder(event.target.value);
                }}
              >
                {SORT_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </SelectField>
            </div>
          ) : null}
        </div>
      ) : null}

      {hasActiveControls && hasMatches ? (
        <div className="flex justify-end">
          <PressButton size="sm" onClick={onClearAll}>Clear filters</PressButton>
        </div>
      ) : null}
    </div>
  );
}

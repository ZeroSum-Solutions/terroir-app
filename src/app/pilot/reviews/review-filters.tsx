"use client";

import { Check, Search, X } from "lucide-react";
import { useId, type RefObject } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { ReviewRow } from "@/domains/pilot/reviews/port";
import { cn } from "@/lib/utils";
import { nameOf } from "../people/person-name";
import { INPUT } from "../setup/setup-api";
import { vintageLabel } from "./reviews-words";

export const REVIEW_FILTER_MIN_ROWS = 2;

export type ReviewSortOrder = "recent" | "highest" | "lowest";
export type IndexedReview = { review: ReviewRow; haystack: string; hasNotes: boolean; index: number };
export type ReviewFilterCounts = { all: number; withNotes: number };

const SORT_OPTIONS: readonly [ReviewSortOrder, string][] = [
  ["recent", "Most recent"],
  ["highest", "Highest rated"],
  ["lowest", "Lowest rated"],
];
const isSortOrder = (value: string): value is ReviewSortOrder => SORT_OPTIONS.some(([order]) => order === value);

/** Normalizes to NFC, strips Latin combining marks, and folds Greek final sigma so partial queries match consistently without collapsing distinct non-Latin scripts. */
export function foldReviewText(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\p{Script=Latin}\p{Mn}*/gu, (segment) => segment.normalize("NFD").replace(/\p{Mn}+/gu, ""))
    .toLowerCase()
    .replace(/ς/gu, "σ");
}

function searchTerms(query: string): string[] {
  return foldReviewText(query.trim()).split(/\s+/).filter(Boolean);
}

/** Precomputes folded search haystacks and note presence once per loaded review list. */
export function indexReviews(reviews: readonly ReviewRow[]): IndexedReview[] {
  return reviews.map((review, index) => {
    const handle = review.author.state === "member" ? `@${review.author.handle} ${review.author.handle}` : "";
    const vintage = review.vintage !== null ? vintageLabel(review.vintage) : "";
    const text = review.text ?? "";
    return {
      review,
      index,
      hasNotes: text.trim().length > 0,
      haystack: foldReviewText(`${nameOf(review.author)} ${handle} ${vintage} ${text}`),
    };
  });
}

export function matchReviewSearch(indexed: readonly IndexedReview[], query: string): IndexedReview[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((item) => terms.every((term) => item.haystack.includes(term)));
}

export function countReviewFilters(searchMatched: readonly IndexedReview[]): ReviewFilterCounts {
  let withNotes = 0;
  for (const item of searchMatched) {
    if (item.hasNotes) withNotes += 1;
  }
  return { all: searchMatched.length, withNotes };
}

/** Applies note filter and deterministic rating sort (preserving server order on ties). */
export function selectReviews(
  searchMatched: readonly IndexedReview[],
  onlyNotes: boolean,
  order: ReviewSortOrder,
): ReviewRow[] {
  const filtered = onlyNotes ? searchMatched.filter((item) => item.hasNotes) : [...searchMatched];
  if (order === "highest") {
    filtered.sort((a, b) => b.review.halfStars - a.review.halfStars || a.index - b.index);
  } else if (order === "lowest") {
    filtered.sort((a, b) => a.review.halfStars - b.review.halfStars || a.index - b.index);
  }
  return filtered.map((item) => item.review);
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
  onlyNotes: boolean;
  onOnlyNotes: (value: boolean) => void;
  showNotesToggle: boolean;
  counts: ReviewFilterCounts;
  order: ReviewSortOrder;
  onOrder: (value: ReviewSortOrder) => void;
  hasActiveControls: boolean;
  hasMatches: boolean;
  withVintage: boolean;
  onClearAll: () => void;
};

/** Search, sort, and tasting-note filter controls for loaded wine reviews. */
export function ReviewFilters({
  searchRef,
  query,
  onQuery,
  onClearQuery,
  onlyNotes,
  onOnlyNotes,
  showNotesToggle,
  counts,
  order,
  onOrder,
  hasActiveControls,
  hasMatches,
  withVintage,
  onClearAll,
}: Props) {
  const searchId = useId();
  const sortId = useId();

  return (
    <div role="search" aria-label="Filter loaded reviews" className="grid w-full gap-sm">
      <div className="grid gap-sm sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid gap-xs">
          <label htmlFor={searchId} className="text-control font-medium">Search loaded reviews</label>
          <div className="relative">
            <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-ink-soft" />
            <input
              ref={searchRef}
              id={searchId}
              type="search"
              maxLength={160}
              autoComplete="off"
              enterKeyHint="search"
              placeholder={withVintage ? "Tasting notes, reviewer or vintage" : "Tasting notes or reviewer"}
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              className={cn(INPUT, "mt-0 pl-10 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear review search"
                onClick={onClearQuery}
                className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
              >
                <X size={20} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        <div className="grid gap-xs">
          <label htmlFor={sortId} className="text-control font-medium">Sort reviews</label>
          <SelectField
            id={sortId}
            className={cn(INPUT, "mt-0")}
            value={order}
            onChange={(event) => { if (isSortOrder(event.target.value)) onOrder(event.target.value); }}
          >
            {SORT_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </SelectField>
        </div>
      </div>

      {showNotesToggle || (hasActiveControls && hasMatches) ? (
        <div className="flex flex-wrap items-center justify-between gap-sm">
          {showNotesToggle ? (
            <div role="group" aria-label="Filter loaded reviews" className="flex flex-wrap gap-xs">
              <button type="button" aria-pressed={!onlyNotes} onClick={() => onOnlyNotes(false)} className={chipClass(!onlyNotes)}>
                {!onlyNotes ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                <span>All ({counts.all})</span>
              </button>
              <button type="button" aria-pressed={onlyNotes} onClick={() => onOnlyNotes(true)} className={chipClass(onlyNotes)}>
                {onlyNotes ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                <span>With notes ({counts.withNotes})</span>
              </button>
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

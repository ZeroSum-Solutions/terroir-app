"use client";

import { Check, Search, X } from "lucide-react";
import { useId, type RefObject } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { Post } from "@/domains/pilot/feed/port";
import { cn } from "@/lib/utils";
import { INPUT } from "../setup/setup-api";
import { authorName } from "./post-card";

export const FEED_FILTER_MIN_POSTS = 2;

export type FeedContentFilter = "all" | "wines" | "photos";
export type IndexedFeedPost = { post: Post; haystack: string };
export type FeedFilterCounts = Record<FeedContentFilter, number>;

const BASE_OPTIONS: readonly { value: FeedContentFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "photos", label: "With photos" },
];
const WINE_OPTION = { value: "wines", label: "With wines" } as const;

/** Normalizes to NFC, strips Latin combining marks, and folds Greek final sigma so prefix queries match consistently without collapsing distinct non-Latin marks. */
export function foldFeedText(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\p{Script=Latin}\p{Mn}*/gu, (segment) => segment.normalize("NFD").replace(/\p{Mn}+/gu, ""))
    .toLowerCase()
    .replace(/ς/gu, "σ");
}

function searchTerms(query: string): string[] {
  return foldFeedText(query.trim()).split(/\s+/).filter(Boolean);
}

/** Precomputes folded search haystacks across author, post words, tagged wines, and photo descriptions once per loaded list. */
export function indexFeedPosts(posts: readonly Post[]): IndexedFeedPost[] {
  return posts.map((post) => {
    const handle = post.author.state === "member" ? `@${post.author.handle} ${post.author.handle}` : "";
    const wines = post.wines.map((wine) => `${wine.producer} ${wine.name} ${wine.vintage ?? ""}`).join(" ");
    const photos = post.photos.map((photo) => photo.description ?? "").join(" ");
    return {
      post,
      haystack: foldFeedText(`${authorName(post)} ${handle} ${post.text ?? ""} ${wines} ${photos}`),
    };
  });
}

export function matchFeedSearch(indexed: readonly IndexedFeedPost[], query: string): IndexedFeedPost[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((item) => terms.every((term) => item.haystack.includes(term)));
}

export function matchesFeedContent(post: Post, filter: FeedContentFilter): boolean {
  if (filter === "all") return true;
  if (filter === "wines") return post.wines.length > 0;
  return post.photos.length > 0;
}

/** Counts loaded posts matching the active search query per content filter in one pass. */
export function countFeedFilters(searchMatched: readonly IndexedFeedPost[]): FeedFilterCounts {
  const counts: FeedFilterCounts = { all: searchMatched.length, wines: 0, photos: 0 };
  for (const { post } of searchMatched) {
    if (post.wines.length > 0) counts.wines += 1;
    if (post.photos.length > 0) counts.photos += 1;
  }
  return counts;
}

/** One choice among a few. */
export const chipClass = (active: boolean) => cn(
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
  filter: FeedContentFilter;
  onFilter: (value: FeedContentFilter) => void;
  counts: FeedFilterCounts;
  showWineFilter: boolean;
  hasFilters: boolean;
  hasMatches: boolean;
  onClearFilters: () => void;
};

/** Search bar and content filter chips for narrowing loaded feed posts. */
export function FeedFilters({
  searchRef,
  query,
  onQuery,
  onClearQuery,
  filter,
  onFilter,
  counts,
  showWineFilter,
  hasFilters,
  hasMatches,
  onClearFilters,
}: Props) {
  const searchId = useId();
  const options = showWineFilter ? [BASE_OPTIONS[0], WINE_OPTION, BASE_OPTIONS[1]] : BASE_OPTIONS;
  return (
    <div role="search" aria-label="Filter loaded posts" className="grid gap-sm">
      <div className="grid gap-xs">
        <label htmlFor={searchId} className="sr-only">Filter loaded posts</label>
        <div className="relative">
          <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-ink-soft" />
          <input
            ref={searchRef}
            id={searchId}
            type="search"
            maxLength={160}
            autoComplete="off"
            enterKeyHint="search"
            placeholder="Search loaded posts by wine, person or words"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            className={cn(INPUT, "mt-0 pl-10 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear feed search"
              onClick={onClearQuery}
              className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
            >
              <X size={20} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-sm">
        <div role="group" aria-label="Filter posts by content" className="flex flex-wrap gap-xs">
          {options.map((option) => {
            const active = filter === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => onFilter(option.value)}
                className={chipClass(active)}
              >
                {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
                <span>{option.label} ({counts[option.value]})</span>
              </button>
            );
          })}
        </div>
        {hasFilters && hasMatches ? (
          <PressButton size="sm" onClick={onClearFilters}>Clear filters</PressButton>
        ) : null}
      </div>
    </div>
  );
}

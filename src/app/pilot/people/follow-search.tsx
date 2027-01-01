"use client";

import { Search, X } from "lucide-react";
import { useId, type RefObject } from "react";

import { cn } from "@/lib/utils";
import { INPUT } from "../setup/setup-api";
import { calledIn, when } from "./follow-words";
import type { FollowItem } from "./use-follow-list";

export const FOLLOW_SEARCH_MIN_ROWS = 2;

export type IndexedFollowItem = {
  item: FollowItem;
  index: number;
  key: string;
  haystack: string;
};

/** Stable row key matching FollowLists's list rendering. */
export const followItemKey = (item: FollowItem, index: number) =>
  item.person.state === "former" ? `former-${index}` : `${item.person.memberId} ${item.since}`;

/** Normalizes to NFC, strips Latin combining marks, lowercases, and folds Greek final sigma. */
function foldFollowText(value: string): string {
  return value
    .normalize("NFC")
    .replace(/\p{Script=Latin}\p{Mn}*/gu, (segment) => segment.normalize("NFD").replace(/\p{Mn}+/gu, ""))
    .toLowerCase()
    .replace(/ς/gu, "σ");
}

function searchTerms(query: string): string[] {
  return foldFollowText(query.trim()).split(/\s+/).filter(Boolean);
}

/** Precomputes folded search haystacks once per loaded follow list. */
export function indexFollowItems(people: readonly FollowItem[]): IndexedFollowItem[] {
  return people.map((item, index) => {
    const memberExtra = item.person.state === "member" ? `${item.person.displayName} @${item.person.handle} ${item.person.handle}` : "";
    return {
      item,
      index,
      key: followItemKey(item, index),
      haystack: foldFollowText(`${calledIn(item)} ${memberExtra} ${when(item.since)}`),
    };
  });
}

export function filterFollowItems(indexed: readonly IndexedFollowItem[], query: string): IndexedFollowItem[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((entry) => terms.every((term) => entry.haystack.includes(term)));
}

type Props = {
  searchRef: RefObject<HTMLInputElement | null>;
  listLabel: string;
  query: string;
  onQuery: (value: string) => void;
  onClear: () => void;
};

/** Folded search field for narrowing loaded Requests, Followers, or Following lists. */
export function FollowSearch({ searchRef, listLabel, query, onQuery, onClear }: Props) {
  const searchId = useId();
  const lower = listLabel.toLowerCase();
  return (
    <div role="search" aria-label={`Search loaded ${lower}`} className="grid gap-xs">
      <label htmlFor={searchId} className="text-control font-medium">Search loaded {lower}</label>
      <div className="relative">
        <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-sm top-1/2 -translate-y-1/2 text-ink-soft" />
        <input
          ref={searchRef}
          id={searchId}
          type="search"
          maxLength={160}
          autoComplete="off"
          enterKeyHint="search"
          placeholder="Name or @handle"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          className={cn(INPUT, "mt-0 pl-10 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear people search"
            onClick={onClear}
            className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
          >
            <X size={20} strokeWidth={2} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

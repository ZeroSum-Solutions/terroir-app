"use client";

import { Search, X } from "lucide-react";
import { useId, type RefObject } from "react";

import { SelectField } from "@/components/terroir-ui/select-field";
import type { InboxRead } from "@/domains/pilot/inbox/port";
import { wineWords } from "@/domains/pilot/wines/port";
import { readingTime } from "@/domains/setup/reading-time";
import { foldSearchText } from "@/lib/pilot/fold-search-text";
import { cn } from "@/lib/utils";

import { INPUT } from "../setup/setup-api";
import { kindOf, lastLine, nameOf, NOT_ANSWERED, standOf, when, type ChatRow, type TeamRow } from "./inbox-words";
import { noticeWords, type NoticeRow } from "./notice-words";
import { rowId, type ListView } from "./use-inbox-list";

export const INBOX_FILTER_MIN_ROWS = 2;

export type InboxRow =
  | ChatRow
  | NoticeRow
  | TeamRow
  | InboxRead<"received">["rows"][number];

export type InboxFilterOption = {
  id: string;
  label: string;
  count: number;
};

export type IndexedInboxRow<Row extends InboxRow = InboxRow> = {
  row: Row;
  id: string;
  haystack: string;
};

type ViewCopy = {
  searchLabel: string;
  placeholder: string;
  clearSearchLabel: string;
  filterLabel?: string;
  allFilterLabel?: string;
  singular: string;
  plural: string;
};

export const INBOX_FILTER_COPY: Record<ListView, ViewCopy> = {
  chats: {
    searchLabel: "Search loaded chats",
    placeholder: "Name, message or wine",
    clearSearchLabel: "Clear chats search",
    filterLabel: "Filter chats",
    allFilterLabel: "All chats",
    singular: "chat",
    plural: "chats",
  },
  page_chats: {
    searchLabel: "Search loaded chats",
    placeholder: "Name, message or wine",
    clearSearchLabel: "Clear chats search",
    filterLabel: "Filter chats",
    allFilterLabel: "All chats",
    singular: "chat",
    plural: "chats",
  },
  requests: {
    searchLabel: "Search loaded requests",
    placeholder: "Person, message or wine",
    clearSearchLabel: "Clear requests search",
    singular: "request",
    plural: "requests",
  },
  notices: {
    searchLabel: "Search loaded notices",
    placeholder: "Person or notice",
    clearSearchLabel: "Clear notices search",
    filterLabel: "Filter notices",
    allFilterLabel: "All notices",
    singular: "notice",
    plural: "notices",
  },
  received: {
    searchLabel: "Search loaded messages",
    placeholder: "Date, person number or producer",
    clearSearchLabel: "Clear messages search",
    singular: "message",
    plural: "messages",
  },
};

function chatSearchText(row: ChatRow | TeamRow, ofTeam: boolean): string {
  const otherHandle = row.other.state === "member" ? `@${row.other.handle} ${row.other.handle}` : "";
  const sender = row.last?.state === "shown"
    ? row.last.mine
      ? "You"
      : "by" in row.last && row.last.by !== null
        ? `${nameOf(row.last.by)} ${row.last.by.state === "member" ? `@${row.last.by.handle}` : ""}`
        : ""
    : "";
  const attachedWine = row.last?.state === "shown" && row.last.wine ? wineWords(row.last.wine) : "";
  return `${nameOf(row.other)} ${otherHandle} ${sender} ${lastLine(row)} ${attachedWine} ${kindOf(row) ?? ""} ${standOf(row, ofTeam) ?? ""} ${when(row.at)}`;
}

function rowSearchText(row: InboxRow, writerLabel: string | null, ofTeam: boolean): string {
  if ("noticeId" in row) {
    const { name, words } = noticeWords(row);
    const handle = row.by?.state === "member" ? `@${row.by.handle} ${row.by.handle}` : "";
    return `${name ?? ""} ${handle} ${words} ${when(row.at)}`;
  }
  if ("messageId" in row) {
    return `${readingTime(row.at)} ${writerLabel ?? ""}`;
  }
  return chatSearchText(row, ofTeam);
}

/** Precomputes folded search haystacks once per loaded list, independent of query or freshness state. */
export function indexInboxRows<Row extends InboxRow>(
  rows: readonly Row[],
  writerLabels: readonly string[] | null,
  /** They are what people wrote to a producer's page, for its team. */
  ofTeam = false,
): IndexedInboxRow<Row>[] {
  return rows.map((row, index) => ({
    row,
    id: rowId(row),
    haystack: foldSearchText(rowSearchText(row, writerLabels?.[index] ?? null, ofTeam)),
  }));
}

export function matchInboxSearch<Row extends InboxRow>(
  indexed: readonly IndexedInboxRow<Row>[],
  query: string,
): IndexedInboxRow<Row>[] {
  const terms = foldSearchText(query.trim()).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((entry) => terms.every((term) => entry.haystack.includes(term)));
}

type CategoryDef = {
  id: string;
  label: string;
  match: (entry: IndexedInboxRow, fresh: ReadonlySet<string>) => boolean;
};

const isNoticeNew = (entry: IndexedInboxRow, fresh: ReadonlySet<string>) =>
  "noticeId" in entry.row && (entry.row.isNew || fresh.has(entry.row.noticeId));

const CHAT_CATEGORIES: readonly CategoryDef[] = [
  { id: "unread", label: "Unread", match: ({ row }) => "chatId" in row && row.unread > 0 },
  { id: "clubs", label: "Clubs", match: ({ row }) => "chatId" in row && kindOf(row) === "Club" },
  { id: "producers", label: "Producers", match: ({ row }) => "chatId" in row && kindOf(row) === "Producer" },
  { id: "direct", label: "Direct", match: ({ row }) => "chatId" in row && kindOf(row) === null },
  {
    id: "waiting",
    label: "Waiting for an answer",
    match: ({ row }) => "chatId" in row && row.state === "waiting" && standOf(row, false) !== null,
  },
];

/** Nobody on the team has answered these, also when the newest message was taken back. */
const TEAM_CATEGORIES: readonly CategoryDef[] = [
  CHAT_CATEGORIES[0],
  { id: "waiting", label: NOT_ANSWERED, match: ({ row }) => "chatId" in row && row.state === "waiting" },
];

const NOTICE_CATEGORIES: readonly CategoryDef[] = [
  { id: "new", label: "New", match: (entry, fresh) => isNoticeNew(entry, fresh) },
  { id: "earlier", label: "Earlier", match: (entry, fresh) => !isNoticeNew(entry, fresh) },
];

export function categoriesForView(view: ListView): readonly CategoryDef[] {
  if (view === "chats") return CHAT_CATEGORIES;
  if (view === "page_chats") return TEAM_CATEGORIES;
  if (view === "notices") return NOTICE_CATEGORIES;
  return [];
}

export function countInboxCategories<Row extends InboxRow>(
  entries: readonly IndexedInboxRow<Row>[],
  categories: readonly CategoryDef[],
  fresh: ReadonlySet<string>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const choice of categories) {
    let total = 0;
    for (const entry of entries) {
      if (choice.match(entry, fresh)) total += 1;
    }
    counts[choice.id] = total;
  }
  return counts;
}

export function filterInboxByCategory<Row extends InboxRow>(
  entries: readonly IndexedInboxRow<Row>[],
  categoryId: string,
  categories: readonly CategoryDef[],
  fresh: ReadonlySet<string>,
): IndexedInboxRow<Row>[] {
  if (categoryId === "all") return [...entries];
  const chosen = categories.find((item) => item.id === categoryId);
  if (!chosen) return [...entries];
  return entries.filter((entry) => chosen.match(entry, fresh));
}

/** True when any newly unread notice is hidden by the active filter or search, so notices_seen must wait. */
export function hasHiddenNewNotice(
  indexed: readonly IndexedInboxRow[],
  searchMatched: readonly IndexedInboxRow[],
  categoryId: string,
): boolean {
  const newRows = indexed.filter((entry) => "noticeId" in entry.row && entry.row.isNew);
  if (newRows.length === 0) return false;
  if (categoryId === "earlier") return true;
  const matchedIds = new Set(searchMatched.map((entry) => entry.id));
  return newRows.some((entry) => !matchedIds.has(entry.id));
}

type BarProps = {
  view: ListView;
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQuery: (value: string) => void;
  onClearQuery: () => void;
  category: string;
  onCategory: (value: string) => void;
  showCategory: boolean;
  categoryOptions: readonly InboxFilterOption[];
  totalMatchedCount: number;
};

/** Progressive folded search + optional native select filter for Inbox lists. */
export function InboxFilterBar({
  view,
  searchRef,
  query,
  onQuery,
  onClearQuery,
  category,
  onCategory,
  showCategory,
  categoryOptions,
  totalMatchedCount,
}: BarProps) {
  const searchId = useId();
  const filterId = useId();
  const copy = INBOX_FILTER_COPY[view];

  return (
    <div data-filter="" role="search" aria-label={copy.searchLabel} className="mb-md grid w-full gap-sm">
      <div className={cn("grid gap-sm", showCategory ? "sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]" : undefined)}>
        <div className="grid gap-xs">
          <label htmlFor={searchId} className="text-control font-medium">{copy.searchLabel}</label>
          <div className="relative">
            <Search size={18} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-soft" />
            <input
              ref={searchRef}
              id={searchId}
              type="search"
              maxLength={160}
              autoComplete="off"
              enterKeyHint="search"
              placeholder={copy.placeholder}
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              className={cn(INPUT, "mt-0 pl-10 [&::-webkit-search-cancel-button]:appearance-none", query ? "pr-12" : "")}
            />
            {query ? (
              <button
                type="button"
                aria-label={copy.clearSearchLabel}
                onClick={onClearQuery}
                className="absolute right-0.5 top-1/2 grid min-h-11 min-w-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
              >
                <X size={20} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        {showCategory && copy.filterLabel ? (
          <div className="grid gap-xs">
            <label htmlFor={filterId} className="text-control font-medium">{copy.filterLabel}</label>
            <SelectField
              id={filterId}
              className={cn(INPUT, "mt-0")}
              value={category}
              onChange={(event) => onCategory(event.target.value)}
            >
              <option value="all">{copy.allFilterLabel ?? "All"} ({totalMatchedCount})</option>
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

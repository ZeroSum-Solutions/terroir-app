"use client";
import { Check, ChevronDown, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountProposalView, ProposalView } from "@/domains/agents";
import { CountProposalCard } from "../count/variance-review";
import { ProposalCard } from "./proposal-card";
import { sameId } from "./opened-proposal";
import type { VenueSelection } from "./today-api";
import {
  buildUnifiedInbox,
  countInboxKinds,
  countInboxStatuses,
  filterIndexedBySearch,
  indexInboxEntries,
  matchesStatusFilter,
  unsearchedCountsFromIndex,
  type CountProposalItem,
  type InboxEntry,
  type InboxKindFilter,
  type InboxStatusFilter,
} from "./today-inbox-index";
import { UnsearchedCounts } from "./unsearched-counts";

export {
  buildUnifiedInbox,
  compareInboxEntries,
  countsNotSearched,
  matchesInboxSearch,
  matchesStatusFilter,
  type CountProposalItem,
  type InboxEntry,
  type InboxKindFilter,
  type InboxStatusFilter,
} from "./today-inbox-index";

const PILL_TRACK =
  "inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-pill border border-rule bg-surface-sunken/85 p-1 backdrop-blur-sm";
const PILL_ITEM =
  "inline-flex min-h-11 items-center gap-xs rounded-pill border border-transparent px-3.5 text-body-sm font-medium tracking-tight transition-[background,background-color,color,box-shadow] duration-150 focus-ring";
const PILL_ACTIVE =
  "bg-surface-inverse text-on-inverse forced-colors:border-2 forced-colors:underline forced-colors:underline-offset-4";
const PILL_IDLE = "text-ink-soft hover:bg-surface/80 hover:text-ink";

const KIND_OPTIONS: readonly { value: InboxKindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "receiving", label: "Receiving" },
  { value: "count", label: "Counts" },
];

const STATUS_OPTIONS: readonly { value: InboxStatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "pending", label: "Waiting" },
  { value: "executed", label: "Confirmed" },
  { value: "rejected", label: "Rejected" },
  { value: "undone", label: "Undone" },
];

type TodayInboxProps = {
  /** One a link asked for. It leads the page, whatever the filters say. */
  openedId?: string;
  proposals: readonly ProposalView[];
  countProposals: readonly CountProposalItem[];
  scope: VenueSelection;
  /** False only when this person is known to lack the receive grant. */
  canDecideReceiving: boolean;
  /** False only when this person is known to lack the count grant. */
  canDecideCounts: boolean;
  /** `asked` is the row a decision was sent about, or a read began from. */
  onReceiptDecided: (next: ProposalView, asked: ProposalView) => void;
  onReceiptRead: (read: ProposalView, asked: ProposalView) => void;
  onCountDecided: (next: CountProposalItem, asked: CountProposalItem) => void;
  onCountRead: (read: CountProposalView, asked: CountProposalItem) => void;
  /** Shown between what is waiting and what is already decided, whatever the filters say. */
  advice?: ReactNode;
};

/** Below this many items the whole list fits on a phone screen, so filters would only be clutter. */
export const FILTER_MIN_ITEMS = 4;

/** Decisions first, then what happened, in one stable order. Filters appear once the list is long. */
export function TodayInbox({
  openedId,
  proposals: allProposals,
  countProposals: allCounts,
  scope,
  canDecideReceiving,
  canDecideCounts,
  onReceiptDecided,
  onReceiptRead,
  onCountDecided,
  onCountRead,
  advice,
}: TodayInboxProps) {
  const searchId = useId();
  const inboxRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const [kindFilter, setKindFilter] = useState<InboxKindFilter>("all");
  const [statusFilter, setStatusFilter] = useState<InboxStatusFilter>("all");
  const [search, setSearch] = useState("");
  /** Reasons typed and not sent yet, so a card that moves to another section keeps its own. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const isOpened = (item: { id: string }) => openedId !== undefined && sameId(item.id, openedId);
  const opened: InboxEntry[] = buildUnifiedInbox(allProposals.filter(isOpened), allCounts.filter(isOpened), { kind: "all", status: "all", search: "" });
  const proposals = useMemo(() => allProposals.filter((item) => openedId === undefined || !sameId(item.id, openedId)), [allProposals, openedId]);
  const countProposals = useMemo(() => allCounts.filter((item) => openedId === undefined || !sameId(item.id, openedId)), [allCounts, openedId]);
  const totalCount = proposals.length + countProposals.length;
  const indexed = useMemo(() => indexInboxEntries(proposals, countProposals), [proposals, countProposals]);
  const searchMatched = useMemo(() => filterIndexedBySearch(indexed, search), [indexed, search]);
  const kindCounts = useMemo(() => countInboxKinds(searchMatched, statusFilter), [searchMatched, statusFilter]);
  const statusCounts = useMemo(() => countInboxStatuses(searchMatched, kindFilter), [searchMatched, kindFilter]);
  const entries = useMemo(
    () => searchMatched
      .filter(({ entry }) => (kindFilter === "all" || entry.kind === kindFilter) && matchesStatusFilter(entry.proposal, statusFilter))
      .map(({ entry }) => entry),
    [searchMatched, kindFilter, statusFilter],
  );
  const unsearched = useMemo(
    () => unsearchedCountsFromIndex(indexed, { kind: kindFilter, status: statusFilter, search }),
    [indexed, kindFilter, statusFilter, search],
  );
  const filtersActive = kindFilter !== "all" || statusFilter !== "all" || search.trim() !== "";
  // An active filter keeps its controls, so a shrinking list never hides an item with no way back.
  const showFilters = totalCount >= FILTER_MIN_ITEMS || filtersActive;
  const waiting = entries.filter((entry) => entry.proposal.status === "pending");
  const recent = entries.filter((entry) => entry.proposal.status !== "pending");
  const emptyMessage = unsearched.length > 0 ? "Nothing matches in what was searched." : "Nothing matches these filters.";
  const statusLine = !filtersActive ? ""
    : entries.length === 0 && totalCount > 0 ? emptyMessage
    : `Showing ${entries.length} of ${totalCount} ${totalCount === 1 ? "item" : "items"}`;

  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    const target = detailsRef.current?.open ? searchRef.current : summaryRef.current;
    (target ?? inboxRef.current)?.focus();
  }, [showFilters, filtersActive, search]);

  function clearSearch() {
    restoreFocus.current = true;
    setSearch("");
  }

  function clearFilters() {
    restoreFocus.current = true;
    setKindFilter("all");
    setStatusFilter("all");
    setSearch("");
  }

  /** A reason belongs to one decision, so a card starts afresh when it goes from reject to undo. */
  const reasonKey = ({ proposal }: InboxEntry) => `${proposal.id}:${proposal.status === "pending" ? "reject" : "undo"}`;
  const draftFor = (entry: InboxEntry) => {
    const key = reasonKey(entry);
    return { draft: drafts[key], onDraft: (reason: string) => setDrafts((kept) => ({ ...kept, [key]: reason })) };
  };
  const card = (entry: InboxEntry) => (entry.kind === "count" ? (
    <CountProposalCard
      key={`count:${reasonKey(entry)}`}
      proposal={entry.proposal}
      scope={scope}
      onChange={onCountDecided}
      onRead={onCountRead}
      canDecide={canDecideCounts}
      {...draftFor(entry)}
    />
  ) : (
    <ProposalCard
      key={`receiving:${reasonKey(entry)}`}
      proposal={entry.proposal}
      scope={scope}
      onChange={onReceiptDecided}
      onRead={onReceiptRead}
      canDecide={canDecideReceiving}
      {...draftFor(entry)}
    />
  ));

  return (
    <div ref={inboxRef} tabIndex={-1} className="flex min-w-0 flex-col gap-lg outline-none" data-testid="unified-today-inbox">
      {opened.length > 0 ? (
        <section aria-labelledby="today-opened-heading" className="flex min-w-0 flex-col gap-md">
          <h2 id="today-opened-heading" className="font-serif text-subheading text-ink">The one you opened</h2>
          {opened.map(card)}
        </section>
      ) : null}

      {showFilters ? (
        <details ref={detailsRef} className="group min-w-0 rounded-card bg-surface p-md sm:px-lg">
          <summary ref={summaryRef} className="flex min-h-11 list-none cursor-pointer items-center gap-xs text-control font-medium text-ink focus-ring [&::-webkit-details-marker]:hidden">
            <ChevronDown size={18} strokeWidth={2} aria-hidden="true" className="shrink-0 text-ink-soft transition-transform group-open:rotate-180 motion-reduce:transition-none" />
            <span>Filter or search {totalCount} items{filtersActive ? " · filters on" : ""}</span>
          </summary>
          <div className="mt-sm flex min-w-0 flex-col gap-md">
            <PillGroup label="Type" groupLabel="Filter by proposal kind" options={KIND_OPTIONS} counts={kindCounts} value={kindFilter} onChange={setKindFilter} />
            <PillGroup label="Status" groupLabel="Filter by proposal status" options={STATUS_OPTIONS} counts={statusCounts} value={statusFilter} onChange={setStatusFilter} />
            <div className="flex flex-col gap-xs">
              <label htmlFor={searchId} className="text-caption font-medium uppercase tracking-wider text-ink-soft">Search</label>
              <div className="relative">
                <input
                  ref={searchRef}
                  id={searchId}
                  type="search"
                  value={search}
                  placeholder="Wine, producer or invoice number"
                  onChange={(event) => setSearch(event.target.value)}
                  className={`min-h-11 w-full rounded-pill border border-edge bg-surface-raised px-md text-base text-ink transition-colors placeholder:text-grey hover:border-mark/50 focus:bg-surface focus-ring [&::-webkit-search-cancel-button]:appearance-none ${search ? "pr-12" : ""}`}
                />
                {search ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={clearSearch}
                    className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-pill text-ink-soft hover:text-ink focus-ring"
                  >
                    <X size={20} strokeWidth={2} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>
            {filtersActive && entries.length > 0 ? (
              <div className="flex justify-end">
                <PressButton size="sm" onClick={clearFilters}>Clear filters</PressButton>
              </div>
            ) : null}
          </div>
        </details>
      ) : null}

      {/* Kept mounted outside the collapsible disclosure so screen readers announce the first filter and zero-result transitions. */}
      <p aria-live="polite" aria-atomic="true" className={statusLine && entries.length > 0 ? "text-body-sm text-ink-soft" : "sr-only"}>
        {statusLine}
      </p>

      {unsearched.length > 0 ? <UnsearchedCounts counts={unsearched} scope={scope} onRead={onCountRead} /> : null}

      {waiting.length > 0 ? (
        <section aria-labelledby="today-waiting-heading" className="flex min-w-0 flex-col gap-md">
          <h2 id="today-waiting-heading" className="font-serif text-subheading text-ink">Needs a decision</h2>
          {waiting.map(card)}
        </section>
      ) : null}

      {entries.length === 0 && totalCount > 0 && filtersActive ? (
        <div className="flex flex-wrap items-center justify-between gap-sm rounded-card bg-surface p-lg">
          <p className="text-control text-ink-soft">{emptyMessage}</p>
          <PressButton size="sm" onClick={clearFilters}>Clear filters</PressButton>
        </div>
      ) : null}

      {advice}

      {recent.length > 0 ? (
        <section aria-labelledby="today-recent-heading" className="flex min-w-0 flex-col gap-md">
          <h2 id="today-recent-heading" className="font-serif text-subheading text-ink">Already decided</h2>
          {recent.map(card)}
        </section>
      ) : null}
    </div>
  );
}

function PillGroup<T extends string>({ label, groupLabel, options, counts, value, onChange }: {
  label: string; groupLabel: string; options: readonly { value: T; label: string }[]; counts: Record<T, number>; value: T; onChange: (value: T) => void;
}) {
  return (
    <div className="flex flex-col gap-xs">
      <span className="text-caption font-medium uppercase tracking-wider text-ink-soft">{label}</span>
      <div role="group" aria-label={groupLabel} className={PILL_TRACK}>
        {options.map((option) => {
          const active = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              className={`${PILL_ITEM} ${active ? PILL_ACTIVE : PILL_IDLE}`}
              onClick={() => onChange(option.value)}
            >
              {active ? <Check size={16} strokeWidth={2.25} aria-hidden="true" className="shrink-0" /> : null}
              <span>{option.label} ({counts[option.value]})</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

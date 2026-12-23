"use client";
import { useId, useMemo, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountProposalSummary, CountProposalView, ProposalView } from "@/domains/agents";
import { wineLabel } from "@/domains/agents/tools/labels";
import { CountProposalCard, countStatusText, everyWineKnown, hasCountItems } from "../count/variance-review";
import { ProposalCard, formatProposalWine, statusText } from "./proposal-card";
import { sameId } from "./opened-proposal";
import type { VenueSelection } from "./today-api";
import { UnsearchedCounts } from "./unsearched-counts";

const PILL_TRACK =
  "inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-pill border border-rule bg-surface-sunken/85 p-1 backdrop-blur-sm";
const PILL_ITEM =
  "min-h-11 rounded-pill px-3.5 text-body-sm font-medium tracking-tight transition-[background,background-color,color,box-shadow] duration-150 focus-ring";
const PILL_ACTIVE =
  "[background:var(--t-merlot-gradient)] text-white [box-shadow:var(--t-shadow-merlot)]";
const PILL_IDLE = "text-ink-soft hover:bg-surface/80 hover:text-ink";

export type CountProposalItem = CountProposalSummary | CountProposalView;

export type InboxEntry =
  | { kind: "receiving"; proposal: ProposalView }
  | { kind: "count"; proposal: CountProposalItem };

export type InboxKindFilter = "all" | "receiving" | "count";
export type InboxStatusFilter = "all" | "pending" | "executed" | "rejected" | "undone";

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

/** Pending first, then newest-first by createdAt, with deterministic ID tiebreaker. */
export function compareInboxEntries(a: InboxEntry, b: InboxEntry): number {
  const aPending = a.proposal.status === "pending";
  const bPending = b.proposal.status === "pending";
  if (aPending !== bPending) return aPending ? -1 : 1;

  const aTime = Date.parse(a.proposal.createdAt);
  const bTime = Date.parse(b.proposal.createdAt);
  if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
    return bTime - aTime;
  }
  const timeCmp = b.proposal.createdAt.localeCompare(a.proposal.createdAt);
  if (timeCmp !== 0) return timeCmp;

  return a.proposal.id.localeCompare(b.proposal.id);
}

export function matchesStatusFilter(proposal: ProposalView | CountProposalItem, status: InboxStatusFilter): boolean {
  if (status === "all") return true;
  if (status === "undone") return proposal.undoState === "undone";
  if (status === "executed") return proposal.status === "executed" && proposal.undoState !== "undone";
  return proposal.status === status;
}

function searchHaystack(entry: InboxEntry): string {
  if (entry.kind === "receiving") {
    const { proposal } = entry;
    const s = proposal.summary;
    return [
      proposal.id,
      proposal.agentRole,
      statusText(proposal),
      formatProposalWine(s),
      s.producerName ?? "",
      s.wineName ?? "",
      s.sourceRef ?? "",
      s.packageCount ?? "",
      s.packageKind ?? "",
      s.venueName ?? "",
    ].join(" ").toLowerCase();
  }
  const { proposal } = entry;
  const s = proposal.summary;
  const itemText = hasCountItems(proposal)
    ? proposal.items.map((item) => [item.identity ? wineLabel(item.identity) : item.wineName ?? "", item.locationLabel ?? "", item.kind === "bottle" ? item.bottleId : item.lotId].join(" ")).join(" ")
    : "";
  return [
    proposal.id,
    proposal.agentRole,
    countStatusText(proposal),
    `count ${s.itemCount} items ${s.bottleCount} open bottles ${s.sealedCount} sealed stock`,
    s.venueName ?? "",
    itemText,
  ].join(" ").toLowerCase();
}

export function matchesInboxSearch(entry: InboxEntry, rawQuery: string): boolean {
  const terms = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = searchHaystack(entry);
  return terms.every((term) => haystack.includes(term));
}

/** Counts a search could not look inside: only a count read on its own says exactly which wines it holds. */
export function countsNotSearched(
  countProposals: readonly CountProposalItem[], filters: { kind: InboxKindFilter; status: InboxStatusFilter; search: string },
): CountProposalItem[] {
  if (filters.search.trim() === "" || filters.kind === "receiving") return [];
  return countProposals.filter((proposal) => !(hasCountItems(proposal) && everyWineKnown(proposal.items)) && matchesStatusFilter(proposal, filters.status)
    && !matchesInboxSearch({ kind: "count", proposal }, filters.search));
}

export function buildUnifiedInbox(
  proposals: readonly ProposalView[],
  countProposals: readonly CountProposalItem[],
  filters: { kind: InboxKindFilter; status: InboxStatusFilter; search: string },
): InboxEntry[] {
  const combined: InboxEntry[] = [
    ...proposals.map((proposal): InboxEntry => ({ kind: "receiving", proposal })),
    ...countProposals.map((proposal): InboxEntry => ({ kind: "count", proposal })),
  ];
  return combined
    .filter((entry) => (filters.kind === "all" || entry.kind === filters.kind))
    .filter((entry) => matchesStatusFilter(entry.proposal, filters.status))
    .filter((entry) => matchesInboxSearch(entry, filters.search))
    .sort(compareInboxEntries);
}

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
  const entries = useMemo(
    () => buildUnifiedInbox(proposals, countProposals, { kind: kindFilter, status: statusFilter, search }),
    [proposals, countProposals, kindFilter, statusFilter, search],
  );
  const unsearched = useMemo(
    () => countsNotSearched(countProposals, { kind: kindFilter, status: statusFilter, search }),
    [countProposals, kindFilter, statusFilter, search],
  );
  const filtersActive = kindFilter !== "all" || statusFilter !== "all" || search.trim() !== "";
  // An active filter keeps its controls, so a shrinking list never hides an item with no way back.
  const showFilters = totalCount >= FILTER_MIN_ITEMS || filtersActive;
  const waiting = entries.filter((entry) => entry.proposal.status === "pending");
  const recent = entries.filter((entry) => entry.proposal.status !== "pending");

  function clearFilters() {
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
    <div className="flex min-w-0 flex-col gap-lg" data-testid="unified-today-inbox">
      {opened.length > 0 ? (
        <section aria-labelledby="today-opened-heading" className="flex min-w-0 flex-col gap-md">
          <h2 id="today-opened-heading" className="font-serif text-subheading text-ink">The one you opened</h2>
          {opened.map(card)}
        </section>
      ) : null}

      {showFilters ? (
        <details className="group min-w-0 rounded-card border border-rule bg-surface p-md shadow-card sm:px-lg">
          <summary className="flex min-h-11 cursor-pointer items-center text-control font-medium text-ink focus-ring">
            Filter or search {totalCount} items{filtersActive ? " · filters on" : ""}
          </summary>
          <div className="mt-sm flex min-w-0 flex-col gap-md">
            <PillGroup label="Type" groupLabel="Filter by proposal kind" options={KIND_OPTIONS} value={kindFilter} onChange={setKindFilter} />
            <PillGroup label="Status" groupLabel="Filter by proposal status" options={STATUS_OPTIONS} value={statusFilter} onChange={setStatusFilter} />
            <label htmlFor={searchId} className="flex flex-col gap-xs">
              <span className="text-caption font-medium uppercase tracking-wider text-ink-soft">Search</span>
              <input
                id={searchId}
                type="search"
                value={search}
                placeholder="Wine, producer or invoice number"
                onChange={(event) => setSearch(event.target.value)}
                className="min-h-11 w-full rounded-pill border border-edge bg-surface-raised px-md text-base text-ink transition-colors placeholder:text-grey hover:border-mark/50 focus:bg-surface focus-ring"
              />
            </label>
          </div>
        </details>
      ) : null}

      {unsearched.length > 0 ? <UnsearchedCounts counts={unsearched} scope={scope} onRead={onCountRead} /> : null}

      {waiting.length > 0 ? (
        <section aria-labelledby="today-waiting-heading" className="flex min-w-0 flex-col gap-md">
          <h2 id="today-waiting-heading" className="font-serif text-subheading text-ink">Needs a decision</h2>
          {waiting.map(card)}
        </section>
      ) : null}

      {entries.length === 0 && totalCount > 0 && filtersActive ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface p-lg shadow-card">
          <p className="text-control text-ink-soft">{unsearched.length > 0 ? "Nothing matches in what was searched." : "Nothing matches these filters."}</p>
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

function PillGroup<T extends string>({ label, groupLabel, options, value, onChange }: {
  label: string; groupLabel: string; options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void;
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
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

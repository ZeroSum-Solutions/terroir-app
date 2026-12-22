"use client";
import { useId, useMemo, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountProposalSummary, CountProposalView, ProposalView } from "@/domains/agents";
import { CountProposalCard, countStatusText } from "../count/variance-review";
import { ProposalCard, formatProposalWine, statusText } from "./proposal-card";
import type { VenueSelection } from "./today-api";

const PILL_TRACK =
  "inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-pill border border-rule bg-surface-sunken/85 p-1 backdrop-blur-sm";
const PILL_ITEM =
  "min-h-11 rounded-pill px-3.5 text-body-sm font-medium tracking-tight transition-[background,background-color,color,box-shadow] duration-150 focus-ring-inset";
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
  const itemText = "items" in proposal && Array.isArray(proposal.items)
    ? proposal.items.map((item) => [item.wineName ?? "", item.locationLabel ?? "", item.kind === "bottle" ? item.bottleId : item.lotId].join(" ")).join(" ")
    : "";
  return [
    proposal.id,
    proposal.agentRole,
    countStatusText(proposal),
    `count ${s.itemCount} items ${s.bottleCount} open bottles ${s.sealedCount} sealed lots`,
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
  proposals: readonly ProposalView[];
  countProposals: readonly CountProposalItem[];
  scope: VenueSelection;
  onReplaceReceiving: (next: ProposalView) => void;
  onReplaceCount: (next: CountProposalView) => void;
  onReload: () => void;
};

/** Unified, stably-ordered inbox for receiving and exact-count proposals with kind/status/search filters. */
export function TodayInbox({
  proposals,
  countProposals,
  scope,
  onReplaceReceiving,
  onReplaceCount,
  onReload,
}: TodayInboxProps) {
  const searchId = useId();
  const [kindFilter, setKindFilter] = useState<InboxKindFilter>("all");
  const [statusFilter, setStatusFilter] = useState<InboxStatusFilter>("all");
  const [search, setSearch] = useState("");

  const totalCount = proposals.length + countProposals.length;
  const entries = useMemo(
    () => buildUnifiedInbox(proposals, countProposals, { kind: kindFilter, status: statusFilter, search }),
    [proposals, countProposals, kindFilter, statusFilter, search],
  );
  const filtersActive = kindFilter !== "all" || statusFilter !== "all" || search.trim() !== "";

  function clearFilters() {
    setKindFilter("all");
    setStatusFilter("all");
    setSearch("");
  }

  return (
    <div className="flex min-w-0 flex-col gap-md">
      <div className="flex min-w-0 flex-col gap-md rounded-card border border-rule bg-surface p-md shadow-card sm:p-lg">
        <div className="flex flex-col gap-xs">
          <span className="text-caption font-medium uppercase tracking-wider text-ink-soft">Kind</span>
          <div role="group" aria-label="Filter by proposal kind" className={PILL_TRACK}>
            {KIND_OPTIONS.map((option) => {
              const active = kindFilter === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  className={`${PILL_ITEM} ${active ? PILL_ACTIVE : PILL_IDLE}`}
                  onClick={() => setKindFilter(option.value)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-xs">
          <span className="text-caption font-medium uppercase tracking-wider text-ink-soft">Status</span>
          <div role="group" aria-label="Filter by proposal status" className={PILL_TRACK}>
            {STATUS_OPTIONS.map((option) => {
              const active = statusFilter === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  className={`${PILL_ITEM} ${active ? PILL_ACTIVE : PILL_IDLE}`}
                  onClick={() => setStatusFilter(option.value)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <label htmlFor={searchId} className="flex flex-col gap-xs">
          <span className="text-caption font-medium uppercase tracking-wider text-ink-soft">Search proposals</span>
          <input
            id={searchId}
            type="search"
            value={search}
            placeholder="Search wine, summary, or proposal ID…"
            onChange={(event) => setSearch(event.target.value)}
            className="min-h-11 w-full rounded-pill border border-edge bg-surface-raised px-md text-base text-ink transition-colors placeholder:text-grey hover:border-mark/50 focus:bg-surface focus-ring"
          />
        </label>
      </div>

      {entries.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-md" data-testid="unified-today-inbox">
          {entries.map((entry) => (entry.kind === "count" ? (
            <CountProposalCard
              key={`count:${entry.proposal.id}`}
              proposal={entry.proposal}
              scope={scope}
              onChange={onReplaceCount}
              onReload={onReload}
            />
          ) : (
            <ProposalCard
              key={`receiving:${entry.proposal.id}`}
              proposal={entry.proposal}
              scope={scope}
              onChange={onReplaceReceiving}
            />
          )))}
        </div>
      ) : totalCount > 0 && filtersActive ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface p-lg shadow-card">
          <p className="text-control text-ink-soft">No proposals match the current filters.</p>
          <PressButton size="sm" onClick={clearFilters}>Clear filters</PressButton>
        </div>
      ) : null}
    </div>
  );
}

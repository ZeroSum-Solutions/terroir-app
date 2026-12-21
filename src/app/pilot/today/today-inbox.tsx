"use client";
import { useId, useMemo, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { CountProposalSummary, CountProposalView, ProposalView } from "@/domains/agents";
import { CountProposalCard, countStatusText } from "../count/variance-review";
import styles from "../service/pilot-flow.module.css";
import { ProposalCard, formatProposalWine, statusText } from "./proposal-card";
import type { VenueSelection } from "./today-api";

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
      <div className="flex min-w-0 flex-col gap-sm rounded-card border border-edge bg-surface p-sm">
        <div className="flex flex-col gap-xs">
          <span className="text-xs font-medium text-ink-soft">Kind</span>
          <div role="group" aria-label="Filter by proposal kind" className="flex flex-wrap gap-xs">
            {KIND_OPTIONS.map((option) => (
              <PressButton
                key={option.value}
                aria-pressed={kindFilter === option.value}
                className={kindFilter === option.value ? styles.selectedButton : undefined}
                onClick={() => setKindFilter(option.value)}
              >
                {option.label}
              </PressButton>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-xs">
          <span className="text-xs font-medium text-ink-soft">Status</span>
          <div role="group" aria-label="Filter by proposal status" className="flex flex-wrap gap-xs">
            {STATUS_OPTIONS.map((option) => (
              <PressButton
                key={option.value}
                aria-pressed={statusFilter === option.value}
                className={statusFilter === option.value ? styles.selectedButton : undefined}
                onClick={() => setStatusFilter(option.value)}
              >
                {option.label}
              </PressButton>
            ))}
          </div>
        </div>

        <label htmlFor={searchId} className="flex flex-col gap-xs">
          <span className="text-xs font-medium text-ink-soft">Search proposals</span>
          <input
            id={searchId}
            type="search"
            value={search}
            placeholder="Search wine, summary, or proposal ID…"
            onChange={(event) => setSearch(event.target.value)}
            className="min-h-11 w-full rounded-md border border-edge bg-surface px-sm text-base text-ink focus-ring"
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
        <div role="status" className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-edge bg-surface p-sm">
          <p>No proposals match the current filters.</p>
          <PressButton onClick={clearFilters}>Clear filters</PressButton>
        </div>
      ) : null}
    </div>
  );
}

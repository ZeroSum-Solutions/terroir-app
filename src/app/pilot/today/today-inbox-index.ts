import type { CountProposalSummary, CountProposalView, ProposalView } from "@/domains/agents";
import { wineLabel } from "@/domains/agents/tools/labels";
import { countStatusText, everyWineKnown, hasCountItems } from "../count/variance-review";
import { formatProposalWine, statusText } from "./proposal-card";

export type CountProposalItem = CountProposalSummary | CountProposalView;

export type InboxEntry =
  | { kind: "receiving"; proposal: ProposalView }
  | { kind: "count"; proposal: CountProposalItem };

export type InboxKindFilter = "all" | "receiving" | "count";
export type InboxStatusFilter = "all" | "pending" | "executed" | "rejected" | "undone";

export type IndexedInboxEntry = {
  entry: InboxEntry;
  haystack: string;
};

export type InboxKindCounts = Record<InboxKindFilter, number>;
export type InboxStatusCounts = Record<InboxStatusFilter, number>;

/** Strips combining marks on Latin letters only so "cuvee" matches "Cuvée" without collapsing non-Latin scripts. */
export function foldInboxText(value: string): string {
  return value
    .replace(/\p{Script=Latin}\p{Mn}*/gu, (segment) => segment.normalize("NFD").replace(/\p{Mn}+/gu, ""))
    .toLowerCase();
}

export function searchTerms(rawQuery: string): string[] {
  return foldInboxText(rawQuery.trim()).split(/\s+/).filter(Boolean);
}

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
    return foldInboxText([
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
    ].join(" "));
  }
  const { proposal } = entry;
  const s = proposal.summary;
  const itemText = hasCountItems(proposal)
    ? proposal.items
      .map((item) => [item.identity ? wineLabel(item.identity) : item.wineName ?? "", item.locationLabel ?? "", item.kind === "bottle" ? item.bottleId : item.lotId].join(" "))
      .join(" ")
    : "";
  return foldInboxText([
    proposal.id,
    proposal.agentRole,
    countStatusText(proposal),
    `count ${s.itemCount} items ${s.bottleCount} open bottles ${s.sealedCount} sealed stock`,
    s.venueName ?? "",
    itemText,
  ].join(" "));
}

function matchesTerms(haystack: string, terms: readonly string[]): boolean {
  return terms.length === 0 || terms.every((term) => haystack.includes(term));
}

export function matchesInboxSearch(entry: InboxEntry, rawQuery: string): boolean {
  const terms = searchTerms(rawQuery);
  if (terms.length === 0) return true;
  return matchesTerms(searchHaystack(entry), terms);
}

/** Pre-sorts entries and precomputes folded search haystacks once per data load. */
export function indexInboxEntries(
  proposals: readonly ProposalView[],
  countProposals: readonly CountProposalItem[],
): IndexedInboxEntry[] {
  const combined: InboxEntry[] = [
    ...proposals.map((proposal): InboxEntry => ({ kind: "receiving", proposal })),
    ...countProposals.map((proposal): InboxEntry => ({ kind: "count", proposal })),
  ];
  combined.sort(compareInboxEntries);
  return combined.map((entry) => ({ entry, haystack: searchHaystack(entry) }));
}

export function filterIndexedBySearch(
  indexed: readonly IndexedInboxEntry[],
  rawQuery: string,
): IndexedInboxEntry[] {
  const terms = searchTerms(rawQuery);
  if (terms.length === 0) return [...indexed];
  return indexed.filter((item) => matchesTerms(item.haystack, terms));
}

/** Cross-filtered kind counts: reflects active search and status filter. */
export function countInboxKinds(
  searchMatched: readonly IndexedInboxEntry[],
  status: InboxStatusFilter,
): InboxKindCounts {
  const counts: InboxKindCounts = { all: 0, receiving: 0, count: 0 };
  for (const { entry } of searchMatched) {
    if (!matchesStatusFilter(entry.proposal, status)) continue;
    counts.all += 1;
    counts[entry.kind] += 1;
  }
  return counts;
}

/** Cross-filtered status counts: reflects active search and kind filter. */
export function countInboxStatuses(
  searchMatched: readonly IndexedInboxEntry[],
  kind: InboxKindFilter,
): InboxStatusCounts {
  const counts: InboxStatusCounts = { all: 0, pending: 0, executed: 0, rejected: 0, undone: 0 };
  for (const { entry } of searchMatched) {
    if (kind !== "all" && entry.kind !== kind) continue;
    counts.all += 1;
    const { proposal } = entry;
    if (proposal.undoState === "undone") counts.undone += 1;
    else if (proposal.status === "executed") counts.executed += 1;
    else if (proposal.status === "pending") counts.pending += 1;
    else if (proposal.status === "rejected") counts.rejected += 1;
  }
  return counts;
}

/** Counts a search could not look inside, reusing precomputed folded haystacks. */
export function unsearchedCountsFromIndex(
  indexed: readonly IndexedInboxEntry[],
  filters: { kind: InboxKindFilter; status: InboxStatusFilter; search: string },
): CountProposalItem[] {
  const terms = searchTerms(filters.search);
  if (terms.length === 0 || filters.kind === "receiving") return [];
  const missing: CountProposalItem[] = [];
  for (const { entry, haystack } of indexed) {
    if (entry.kind !== "count") continue;
    const { proposal } = entry;
    if (hasCountItems(proposal) && everyWineKnown(proposal.items)) continue;
    if (!matchesStatusFilter(proposal, filters.status)) continue;
    if (!matchesTerms(haystack, terms)) missing.push(proposal);
  }
  return missing;
}

/** Counts a search could not look inside: only a count read on its own says exactly which wines it holds. */
export function countsNotSearched(
  countProposals: readonly CountProposalItem[],
  filters: { kind: InboxKindFilter; status: InboxStatusFilter; search: string },
): CountProposalItem[] {
  if (filters.search.trim() === "" || filters.kind === "receiving") return [];
  return countProposals.filter(
    (proposal) => !(hasCountItems(proposal) && everyWineKnown(proposal.items))
      && matchesStatusFilter(proposal, filters.status)
      && !matchesInboxSearch({ kind: "count", proposal }, filters.search),
  );
}

export function buildUnifiedInbox(
  proposals: readonly ProposalView[],
  countProposals: readonly CountProposalItem[],
  filters: { kind: InboxKindFilter; status: InboxStatusFilter; search: string },
): InboxEntry[] {
  return filterIndexedBySearch(indexInboxEntries(proposals, countProposals), filters.search)
    .filter(({ entry }) => (filters.kind === "all" || entry.kind === filters.kind) && matchesStatusFilter(entry.proposal, filters.status))
    .map(({ entry }) => entry);
}

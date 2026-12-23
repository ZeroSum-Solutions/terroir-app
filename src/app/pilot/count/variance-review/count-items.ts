import { mlWords, type CountProposalSummary, type CountProposalView } from "@/domains/agents";
import { wineLabel } from "@/domains/agents/tools/labels";

export type CountItem = CountProposalView["items"][number];
export type AnyCountProposal = CountProposalView | CountProposalSummary;

export function hasCountItems(proposal: AnyCountProposal): proposal is CountProposalView {
  return "items" in proposal && Array.isArray(proposal.items);
}

/**
 * `next` with the items already read for it. The items and their wines never change for one id and digest, so they
 * outlive a refresh. The decision never comes from `known`: status and undo are always as `next` says.
 */
export function carryCountItems<T extends AnyCountProposal>(known: AnyCountProposal | null | undefined, next: T): T | CountProposalView {
  if (!known || known.id !== next.id || known.digest !== next.digest || !hasCountItems(known)) return next;
  if (!hasCountItems(next)) return { ...next, items: known.items };
  const wines = new Map(known.items.map((item) => [item.lotId, item.identity]));
  return { ...next, items: next.items.map((item) => ({ ...item, identity: item.identity ?? wines.get(item.lotId) })) };
}

/** True when every item says exactly which wine it is, so a person can tell two vintages apart before deciding. */
export const everyWineKnown = (items: readonly CountItem[]) => items.every((item) => item.identity !== undefined);

/**
 * A count as a decision left it. The answer lists amounts but not which wines they are, so they stay only when the
 * amounts were already open. Otherwise the count goes back to a summary, and its amounts can be opened with their wines.
 */
export function withDecision(shown: AnyCountProposal, answer: CountProposalView): AnyCountProposal {
  const next = carryCountItems(shown, answer);
  if (!hasCountItems(next) || hasCountItems(shown) || everyWineKnown(next.items)) return next;
  const { items: _items, ...summary } = next;
  return summary;
}

export const countItemKey = (item: CountItem) => (item.kind === "bottle" ? `b:${item.bottleId}` : `s:${item.lotId}:${item.custodyLocationId}`);

/** True when the list is the whole count its summary speaks of: as many items, bottles and lots, and none twice. */
function matchesSummary({ items, summary }: CountProposalView): boolean {
  const bottles = items.filter((item) => item.kind === "bottle").length;
  return items.length === summary.itemCount && bottles === summary.bottleCount && items.length - bottles === summary.sealedCount
    && new Set(items.map((item) => countItemKey(item).toLowerCase())).size === items.length;
}

/** What keeps a listed count from being confirmed or undone, or null. A decision is about all of it, so all of it must show. */
export function heldBecause(proposal: CountProposalView): string | null {
  if (!matchesSummary(proposal)) return "This list doesn’t match the count";
  return everyWineKnown(proposal.items) ? null : "The producer, vintage and size of these wines aren’t shown";
}

const reading = (item: CountItem) => [
  item.identity ? wineLabel(item.identity) : item.wineName?.trim() || "Unknown wine",
  item.locationLabel?.trim(),
  item.kind === "bottle" ? "open bottle" : "sealed bottles",
].filter(Boolean).join(" · ");

/** The end of an id, or all of it when another id ends the same way. */
const shortCode = (id: string, others: readonly string[]) => (
  others.some((other) => other !== id && other.slice(-6) === id.slice(-6)) ? id : id.slice(-6));

/**
 * Producer, wine, vintage, size and place, then the end of the bottle's or delivery's own id. That is always shown,
 * because stock can hold another that reads the same. Sealed bottles also get the end of their place's id: one delivery
 * can be split across two places with one name, and only one of them may be in this count.
 */
export function countItemLabel(item: CountItem, items: readonly CountItem[]): string {
  const label = reading(item);
  if (item.kind === "bottle") return `${label} ${shortCode(item.bottleId, items.flatMap((other) => (other.kind === "bottle" ? [other.bottleId] : [])))}`;
  const sealed = items.flatMap((other) => (other.kind === "sealed" ? [other] : []));
  return [
    label,
    `delivery ${shortCode(item.lotId, sealed.map((other) => other.lotId))}`,
    `place ${shortCode(item.custodyLocationId, sealed.map((other) => other.custodyLocationId))}`,
  ].join(" · ");
}

export const recordedAmount = (item: CountItem) => (item.kind === "bottle" ? mlWords(item.expectedRemainingMl) : `${item.expectedPackages} sealed`);
export const countedAmount = (item: CountItem) => (item.kind === "bottle" ? mlWords(item.countedRemainingMl) : `${item.countedPackages} sealed`);

/** What undoing does to one item: the count is replaced by what the records said before it. */
export function undoEffect(item: CountItem): string {
  const change = item.kind === "bottle" ? item.expectedRemainingMl - item.countedRemainingMl : item.expectedPackages - item.countedPackages;
  if (change === 0) return `stays at ${recordedAmount(item)}`;
  const amount = item.kind === "bottle" ? mlWords(Math.abs(change)) : `${Math.abs(change)} sealed`;
  return `${change > 0 ? "puts back" : "takes off"} ${amount}, from ${countedAmount(item)} to ${recordedAmount(item)}`;
}

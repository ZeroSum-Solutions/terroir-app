import type { CountProposalSummary, CountProposalView } from "../proposal";

type CountItem = CountProposalView["items"][number];

export const mlWords = (value: number) => `${value.toLocaleString("en-US")} ml`;

/**
 * "1 open bottle and sealed stock". A sealed line is one wine from one delivery in one place, so
 * its number is neither a count of wines nor of bottles; it is given only when there are several.
 */
export function countedThings({ bottleCount, sealedCount, itemCount }: CountProposalSummary["summary"]): string {
  const parts = [
    ...(bottleCount > 0 ? [`${bottleCount} open ${bottleCount === 1 ? "bottle" : "bottles"}`] : []),
    ...(sealedCount > 0 ? [sealedCount === 1 ? "sealed stock" : `sealed stock (${sealedCount} entries)`] : []),
  ];
  return parts.join(" and ") || `${itemCount} ${itemCount === 1 ? "item" : "items"}`;
}

const readsAs = (item: CountItem) => [item.kind, item.wineName?.trim() ?? "", item.locationLabel?.trim() ?? ""].join("\0");

/** A short code, only for a counted item that would otherwise read the same as another one. */
export function countItemCode(item: CountItem, items: readonly CountItem[]): string | null {
  if (items.filter((other) => readsAs(other) === readsAs(item)).length < 2) return null;
  return (item.kind === "bottle" ? item.bottleId : item.lotId).slice(-6);
}

/** "Records say 420 ml, counted 380 ml (40 ml less)". */
export function countDifference(item: CountItem): string {
  const diff = item.kind === "bottle"
    ? item.countedRemainingMl - item.expectedRemainingMl
    : item.countedPackages - item.expectedPackages;
  if (diff === 0) return "no difference";
  return item.kind === "bottle" ? `${mlWords(Math.abs(diff))} ${diff > 0 ? "more" : "less"}`
    : `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"}`;
}

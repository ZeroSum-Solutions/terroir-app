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

/**
 * Which one was counted, always with its short code, in the words the person chose it by in chat
 * ("sealed, delivery 0abcde"). Two vintages of a wine can share every other word on the card.
 */
export function countItemTag(item: CountItem): string {
  return item.kind === "bottle" ? `open bottle ${item.bottleId.slice(-6)}, holds ${mlWords(item.capturedCapacityMl)}` : `sealed, delivery ${item.lotId.slice(-6)}`;
}

/** Said beside Undo when `undoRestoresWithNewBottles` is set. */
export const COUNT_UNDO_NEW_ENTRIES = "Undoing puts the sealed bottles back as new entries in stock.";

/** "Records say 420 ml, counted 380 ml (40 ml less)". */
export function countDifference(item: CountItem): string {
  const diff = item.kind === "bottle"
    ? item.countedRemainingMl - item.expectedRemainingMl
    : item.countedPackages - item.expectedPackages;
  if (diff === 0) return "no difference";
  return item.kind === "bottle" ? `${mlWords(Math.abs(diff))} ${diff > 0 ? "more" : "less"}`
    : `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"}`;
}

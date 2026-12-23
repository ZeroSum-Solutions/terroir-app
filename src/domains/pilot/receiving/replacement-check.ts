import { formatReceiptCost } from "./cost";
import type { ReceiptHistoryRow } from "./history";
import type { ReceiptCostView } from "./history-page";

/** Each amount in its own currency. Amounts are never added together. */
export function costWords(costs: readonly ReceiptCostView[]): string {
  return costs.map(({ cost }) => cost ? formatReceiptCost(cost) : "a cost that can’t be shown for one wine").join(", ");
}

/**
 * What a person should look at again before saving a replacement. None of these
 * stops the save: a correction can be unusual and still right.
 *
 * `costs` holds the costs this person may see on the original. A replacement is
 * always saved without a cost, so a recorded one is named here, on screen only.
 */
export function replacementWarnings(input: {
  original: Pick<ReceiptHistoryRow, "packageId" | "packageCount" | "packageVolumeMl">;
  replacement: { packageId: string; volumeMl: number } | null;
  packageCount: string;
  costs: readonly ReceiptCostView[];
}): string[] {
  const { original, replacement, costs } = input;
  const count = /^[0-9]{1,10}$/.test(input.packageCount) ? Number(input.packageCount) : null;
  const warnings: string[] = [];
  if (replacement && replacement.packageId === original.packageId && count === original.packageCount) {
    warnings.push("This is the same wine, size and number as the original, so your stock would not change.");
  }
  if (replacement && replacement.volumeMl !== original.packageVolumeMl) {
    warnings.push(`The size changes from ${original.packageVolumeMl} ml to ${replacement.volumeMl} ml. Check the label.`);
  }
  if (count !== null && count >= original.packageCount * 10) {
    warnings.push(`That is ${count} instead of ${original.packageCount}. Check the number.`);
  }
  if (costs.length) {
    warnings.push(`The original has a recorded cost: ${costWords(costs)}. The replacement will be saved without a cost, so write the amount down if you still need it.`);
  }
  return warnings;
}

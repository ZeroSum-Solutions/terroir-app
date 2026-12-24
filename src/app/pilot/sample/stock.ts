import type { StockAction, TourWine } from "./types";

/** A previewed stock change. Nothing is applied until the tour confirms it. */
export type Change = {
  action: StockAction;
  wine: TourWine;
  next: TourWine;
  title: string;
  summary: string;
  receipt: string;
};

const BOTTLE_ML = 750;
const MAX_COUNT = 9999;

/**
 * Builds the preview for a stock action on one wine, or returns null when the
 * action does not make sense for that wine. The input list is never changed.
 */
export function proposal(
  wines: TourWine[],
  id: string,
  action: StockAction,
  amount: number,
): Change | null {
  const wine = wines.find((item) => item.id === id);
  if (!wine || !Number.isSafeInteger(amount) || amount < 0) return null;
  const { bottles, remaining } = wine;
  const next: TourWine = { ...wine };
  let title: string;
  let receipt: string;
  switch (action) {
    case "pour":
      if (!amount || amount > remaining) return null;
      next.remaining -= amount;
      title = `Pour ${amount} ml?`;
      receipt = `${amount} ml poured`;
      break;
    case "open":
      if (remaining || !bottles || amount !== 1) return null;
      next.bottles -= 1;
      next.remaining = BOTTLE_ML;
      title = "Open a bottle?";
      receipt = "Bottle opened";
      break;
    case "drink":
      if (!bottles || amount !== 1) return null;
      next.bottles -= 1;
      title = "Log one bottle?";
      receipt = "Bottle logged";
      break;
    case "count":
      if (bottles === amount || amount > MAX_COUNT) return null;
      next.bottles = amount;
      title = "Update the count?";
      receipt = "Count saved";
      break;
    default:
      return null;
  }
  const summary =
    action === "pour"
      ? `${remaining} ml → ${next.remaining} ml left`
      : `${bottles} → ${next.bottles} sealed${action === "open" ? ` · ${BOTTLE_ML} ml open` : ""}`;
  return { action, wine, next, title, summary, receipt };
}

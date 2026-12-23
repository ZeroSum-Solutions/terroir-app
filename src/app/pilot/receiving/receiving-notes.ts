/** Messages that report something that went well. The screen shows them as notes; everything else is a warning. */
export const NOTE = {
  receiptBack: "Your unfinished receipt is back.",
  costBack: "The cost you were entering is back.",
  sendingBack: "The receipt you were sending is back, exactly as it was.",
  costKept: "The latest cost is kept.",
  costDiscarded: "The unsent cost was discarded.",
  substituted: "Find the wine that came instead. The numbers of this row are kept.",
  wineAdded: "The wine is on the wine list now and chosen for this receipt. Nothing is in stock yet.",
  noneAccepted: "None accepted. Nothing was added to stock.",
} as const;
/** A warning, not a note: the list holds as many receipts as it keeps. */
export const LIST_FULL = "The list already holds 100 receipts, the most it keeps. Clear the list before adding another.";

const NOTES = new Set<string>(Object.values(NOTE));
export const isNote = (notice: string) => NOTES.has(notice);

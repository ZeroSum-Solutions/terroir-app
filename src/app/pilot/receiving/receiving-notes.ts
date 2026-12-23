/** Messages that report something that went well. The screen shows them as notes; everything else is a warning. */
export const NOTE = {
  receiptBack: "Your unfinished receipt is back.",
  costBack: "The cost you were entering is back. Check it, then tick that it is right.",
  sendingBack: "The receipt you were sending is back, exactly as it was.",
  costKept: "The latest cost is kept.",
  costDiscarded: "The unsent cost was discarded.",
  substituted: "Find the wine that came instead. The numbers of this row are kept.",
  wineAdded: "The wine is on the wine list now and chosen for this receipt. Nothing is in stock yet.",
  noneAccepted: "None accepted. Nothing was added to stock.",
} as const;

const NOTES = new Set<string>(Object.values(NOTE));
export const isNote = (notice: string) => NOTES.has(notice);
/** One line for the screen: the first warning, or else the first note, or nothing. Good news must not hide something that needs an answer. */
export function firstNotice(notices: readonly (string | null)[]): string {
  const said = notices.filter((notice): notice is string => Boolean(notice));
  return said.find((notice) => !isNote(notice)) ?? said[0] ?? "";
}

/**
 * What each 409 from the physical ledger means for the entry that was sent.
 * stale: the bottle, pour or count is not in the state the entry was based on.
 * conflict: the operation key or the item belongs to something else.
 * Either way nothing was recorded. A code missing here leaves the entry "uncertain",
 * so physical-refusals.test.ts checks this list against the ledger's own.
 */
const REFUSALS: Readonly<Record<string, "stale" | "conflict">> = {
  PHYSICAL_STALE_STATE: "stale",
  PHYSICAL_COUNT_STALE_CUTOFF: "stale",
  PHYSICAL_COUNT_DELIVERY_REVERSED: "stale",
  PHYSICAL_INSUFFICIENT_VOLUME: "stale",
  PHYSICAL_EXPLICIT_WASTE_REQUIRED: "stale",
  PHYSICAL_REVERSAL_INVALID: "stale",
  WRITE_OFF_UNAVAILABLE: "stale",
  POUR_COMP_UNAVAILABLE: "stale",
  POUR_COMP_UNDONE: "stale",
  POUR_COMP_EXISTS: "stale",
  POUR_COMP_LINKED: "stale",
  PHYSICAL_OPERATION_CONFLICT: "conflict",
  PHYSICAL_IDENTITY_MISMATCH: "conflict",
};
export const refusalKind = (code: string): "stale" | "conflict" | null => Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : null;
/**
 * Refusals that need their own words, because "stock changed, try again" is not true of them. Their code is saved with the
 * refused entry, so the heading, the notice, the words after the discard and the count's summary still say it after a reload.
 */
export type RefusalWords = Readonly<{ title: string; notice: string; discarded: string; reason: string }>;
const WORDS: Readonly<Record<string, RefusalWords>> = {
  // A line can group several deliveries, so nobody is told to count it as zero: the others may still be there.
  PHYSICAL_COUNT_DELIVERY_REVERSED: {
    title: "Not recorded: a delivery in this count was taken back",
    notice: "Not recorded: a delivery in this count was taken back out of stock, so nothing can be added to it. Discard this, then choose “Discard this count and start over” and plan a new count from current stock. Receive any bottles you still have from that delivery as a new one.",
    discarded: "Discarded. Stock is reloading. Now choose “Discard this count and start over” and plan a new count from current stock.",
    reason: "a delivery in it was taken back out of stock",
  },
};
export const refusalWords = (code: string | undefined): RefusalWords | undefined => code !== undefined && Object.hasOwn(WORDS, code) ? WORDS[code] : undefined;

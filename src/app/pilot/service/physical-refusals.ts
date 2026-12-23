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
 * Refusals that need their own words, because "stock changed, enter it again" is not true of them. Their code is saved
 * with the refused entry, so the card still says it after a reload.
 */
export type RefusalWords = Readonly<{ title: string; notice: string; discarded: string; /** Ends "The count wasn't recorded because". */ reason?: string }>;
const WORDS: Readonly<Record<string, RefusalWords>> = {
  PHYSICAL_REVERSAL_INVALID: {
    title: "Not recorded: this can’t be undone",
    notice: "Not recorded: this can’t be undone, because the bottle was counted after it, it was undone already or the amount no longer fits in the bottle. Discard this. If the bottle’s level is wrong then, count the bottle again.",
    discarded: "Discarded. Stock is reloading. If the bottle’s level is wrong once it shows, count the bottle again.",
  },
  PHYSICAL_COUNT_DELIVERY_REVERSED: {
    title: "Not recorded: a delivery in this count was taken back or replaced",
    notice: "Not recorded: a delivery in this count was taken back or replaced, so nothing can be added to it. Discard this and start the count over from current stock. After that, check stock, including a delivery that replaced this one, and receive only bottles it still doesn’t show.",
    discarded: "Discarded. Stock is reloading; start the count over once it shows.",
    reason: "a delivery in it was taken back or replaced",
  },
};
export const refusalWords = (code: string | undefined): RefusalWords | undefined => code !== undefined && Object.hasOwn(WORDS, code) ? WORDS[code] : undefined;

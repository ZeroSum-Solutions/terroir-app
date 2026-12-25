/**
 * What each 409 from the physical ledger means for the entry that was sent.
 * stale: the bottle, pour or count is not in the state the entry was based on.
 * conflict: the operation key or the item belongs to something else, or the delivery can’t be set up.
 * Either way nothing was recorded. A code missing here leaves the entry "uncertain",
 * so physical-refusals.test.ts checks this list against the ledger's own.
 */
const REFUSALS: Readonly<Record<string, "stale" | "conflict">> = {
  PHYSICAL_STALE_STATE: "stale",
  PHYSICAL_COUNT_STALE_CUTOFF: "stale",
  PHYSICAL_COUNT_STOCK_MOVED: "stale",
  PHYSICAL_COUNT_SUPERSEDED: "stale",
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
  // Also the answer for a delivery that is too large, so “stock changed first” would not always be true.
  PHYSICAL_LOT_UNAVAILABLE: "conflict",
};
export const refusalKind = (code: string): "stale" | "conflict" | null => Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : null;
/** What to say when the answer arrives, for a refusal of which "stock changed, try again" is not true. It is not saved. */
const NOTICES: Readonly<Record<string, string>> = {
  // These count refusals come from the database after it ran the count and rolled all of it back, so the count was not recorded and its key is free.
  PHYSICAL_COUNT_STOCK_MOVED: "Not recorded: stock of this wine at this place changed after you started counting, for example a delivery was entered. Press Discard and reload stock, then Clear this closed count, and count it again.",
  PHYSICAL_COUNT_SUPERSEDED: "Not recorded: a newer count of this delivery at this place was recorded after you started. Press Discard and reload stock, then Clear this closed count, and count it again.",
  PHYSICAL_COUNT_STALE_CUTOFF: "Not recorded: something in this count changed after you started counting. Press Discard and reload stock, then Clear this closed count, and count it again.",
  // 0194 raises it after the count ran and rolled back, so the count was not recorded and its key is free. A new count no longer offers the delivery.
  PHYSICAL_COUNT_DELIVERY_REVERSED: "Not recorded: a delivery in this count was taken back or replaced, so bottles can’t be added to it. Press Discard and reload stock, then Clear this closed count, and count what is on the shelf.",
  PHYSICAL_REVERSAL_INVALID: "Not recorded: this can’t be undone. The bottle may have been counted or changed since. Discard this to see stock as it is now.",
  // Another tab can send the same setup again and get a receipt once a count finds a sealed bottle. That adds no bottles either,
  // so this says what the refusal did and not that nothing is recorded.
  PHYSICAL_LOT_UNAVAILABLE: "This setup was refused and added no bottles: these bottles can’t be set up here, or there are more than 1,000 in one delivery. Discard this to see stock as it is now.",
};
export const refusalNotice = (code: string | undefined): string | undefined => code !== undefined && Object.hasOwn(NOTICES, code) ? NOTICES[code] : undefined;

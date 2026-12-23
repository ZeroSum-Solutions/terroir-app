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
/** What to say when the answer arrives, for the refusals of which "stock changed, try again" is not true. It is not saved. */
const NOTICES: Readonly<Record<string, string>> = {
  PHYSICAL_REVERSAL_INVALID: "Not recorded: this can’t be undone. It was undone already, the bottle was counted or changed since, or the amount no longer fits. Discard this to see stock as it is now.",
  PHYSICAL_COUNT_DELIVERY_REVERSED: "Not recorded: a delivery in this count was taken back or replaced, so nothing can be added to it. Discard this and start the count over from current stock. After that, check stock, including a delivery that replaced this one, and receive only bottles it still doesn’t show.",
};
export const refusalNotice = (code: string | undefined): string | undefined => code !== undefined && Object.hasOwn(NOTICES, code) ? NOTICES[code] : undefined;

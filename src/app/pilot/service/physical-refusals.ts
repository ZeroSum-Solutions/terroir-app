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
/** Said instead of "reload to try again" where trying the same thing again would only be refused again. */
const NOTICES: Readonly<Record<string, string>> = {
  PHYSICAL_COUNT_DELIVERY_REVERSED: "Not recorded: a delivery in this count was taken back out of stock. Discard this, then count that delivery as zero, or receive the bottles as a new delivery.",
};
export const refusalNotice = (code: string): string | undefined => Object.hasOwn(NOTICES, code) ? NOTICES[code] : undefined;

/**
 * The words a count comparison is told in, shared by chat and the count screen.
 * Import this file directly. The folder's index pulls in Node's crypto, which the browser must not load,
 * and it is read by live suites that admit no clock or locale globals.
 */

const CAUSE: Readonly<Record<string, string>> = {
  sale_in_earlier_window: "a sale from before the first count",
  comp_in_earlier_window: "a comped glass from before the first count",
  pour_in_earlier_window: "a pour from before the first count",
  pour_after_cutoff: "a pour after the last count",
  receipt_reversed_after_cutoff: "a delivery taken back after the last count",
  reversal_of_earlier_window: "an entry undone from before the first count",
  transfer_booked_in_earlier_window: "a transfer recorded before the first count",
  unmatched_pour: "a pour with no matching sale",
  void_or_refund: "a voided or refunded sale",
  duplicate_import: "a sale recorded twice",
  late_receipt: "a delivery recorded late",
  transfer_not_received: "a transfer that hasn’t arrived",
  unmapped_sale: "a sale that isn’t matched to a wine",
  wrong_package_or_vintage: "a different size or vintage",
};

/** What may explain part of a difference. A kind added later still reads as words. */
export const causeWords = (kind: string): string => (Object.hasOwn(CAUSE, kind) ? CAUSE[kind] : "another entry");

export const NO_SALES_ACCESS = "Your account can’t see sales here, and a difference can’t be worked out without them. Ask the restaurant’s owner if you need it.";
export const TWO_COUNTS_NEEDED = "It takes two counts that cover the same bottles in the same places, such as one before service and one after.";
export const SALES_UNCHECKED = "Sales that aren’t matched to a wine couldn’t be checked.";

export const mlWords = (value: number): string => `${value.toLocaleString("en-US")} ml`;
/** Counted minus expected: "375 ml short" or "20 ml over". */
export const gapWords = (value: number): string => (value < 0 ? `${mlWords(-value)} short` : `${mlWords(value)} over`);
export const wineCount = (count: number): string => `${count} ${count === 1 ? "wine" : "wines"}`;

/** "Dec 22, 3:24 AM" at the venue, or on the reader's own clock when no zone is given. A time that can't be read is left out rather than shown raw. */
export function venueTime(iso: string, timeZone?: string): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const show = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } as const;
  try { return new Intl.DateTimeFormat("en-US", { ...show, timeZone }).format(at); } catch { return null; }
}

/** The reader's own reason, without the part every reason ends in. */
export const plainReason = (message: string): string => message
  .replace(/,? so expected stock and variance are unavailable(?: for it)?\./gi, ".")
  .replace(/ ?Expected stock and variance are unavailable\./gi, "").trim();

/** What a report says about itself, beyond the reasons its wines already give. */
export function reportNotes(reason: string | undefined, rows: readonly { message: string }[]): string[] {
  let left = plainReason(reason ?? "").replace(/^Reconciliation is unavailable because [^.]*\./, "");
  for (const row of rows) left = left.replace(plainReason(row.message), "");
  return left.trim() ? [left.trim()] : [];
}

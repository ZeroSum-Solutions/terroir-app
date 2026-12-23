import { fromLocalInput } from "@/lib/pilot/local-datetime";
import type { PosRecovery } from "@/domains/pilot/pos/recovery";

export type SaleDraft = PosRecovery["draft"];
export type SaleField = "packageId" | "sourceEventId" | "occurredAt" | "quantityMl" | "sourceRevision" | "sourceRef";
export type SaleErrors = Partial<Record<SaleField, string>>;
export const SALE_KIND_WORDS: Record<SaleDraft["financialStatus"], string> = { sale: "Sale", void: "Void", refund: "Refund" };
/** Used when the details under "More details" are left alone or empty. */
export const DEFAULT_VERSION = "1", DEFAULT_SOURCE = "Entered by hand";
/** The order the fields are read in, so the first problem is the one a person meets first. */
export const SALE_FIELDS: readonly SaleField[] = ["packageId", "sourceEventId", "occurredAt", "quantityMl", "sourceRevision", "sourceRef"];

const EARLIEST = Date.parse("2000-01-01T00:00:00Z");
const hidden = /[\u0000-\u001f\u007f]/;
export const FUTURE_TIME = "This time hasn’t happened yet. Choose a time in the past.";

export function saleTimeError(iso: string, now: number): string | undefined {
  const at = Date.parse(iso);
  if (!iso || Number.isNaN(at)) return "Choose the date and time of the sale.";
  if (at > now) return FUTURE_TIME;
  if (at < EARLIEST) return "Check the year.";
  return undefined;
}

/** What is wrong with each field, in words that name the field, and the values to save when nothing is. */
export function checkSale(draft: SaleDraft, packageIds: readonly string[], now: number) {
  const errors: SaleErrors = {};
  const sourceEventId = draft.sourceEventId.trim();
  const sourceRevision = draft.sourceRevision.trim() || DEFAULT_VERSION, sourceRef = draft.sourceRef.trim() || DEFAULT_SOURCE;
  const quantityMl = /^[0-9]{1,5}$/.test(draft.quantityMl.trim()) ? Number(draft.quantityMl) : 0;
  if (!draft.packageId || !packageIds.includes(draft.packageId)) errors.packageId = "Choose the wine that was sold.";
  if (!sourceEventId) errors.sourceEventId = "Enter the number on the till record.";
  else if (hidden.test(sourceEventId)) errors.sourceEventId = "Type the till record number again. It has a character that can’t be saved.";
  const time = saleTimeError(draft.occurredAt, now);
  if (time) errors.occurredAt = time;
  if (quantityMl < 1 || quantityMl > 30_000) errors.quantityMl = "Enter a whole number of ml from 1 to 30,000.";
  if (hidden.test(sourceRevision)) errors.sourceRevision = "Type the version again. It has a character that can’t be saved.";
  if (hidden.test(sourceRef)) errors.sourceRef = "Type where it came from again. It has a character that can’t be saved.";
  // An older draft kept its time in another written form; the same instant is sent either way.
  const occurredAt = time ? "" : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(draft.occurredAt) ? draft.occurredAt : fromLocalInput(draft.occurredAt);
  return { errors, first: SALE_FIELDS.find(field => errors[field]), values: { sourceEventId, sourceRevision, sourceRef, quantityMl, occurredAt } };
}

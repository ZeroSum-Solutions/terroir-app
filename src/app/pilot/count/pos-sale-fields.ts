import { posObservationSchema, type PosRequest, type PosWorkspace } from "@/domains/pilot/pos/contract";
import { localTimeProblem, readInstant } from "@/lib/pilot/local-datetime";
import { emptyPosDraft, type PosRecovery } from "@/domains/pilot/pos/recovery";

export type SaleDraft = PosRecovery["draft"];
export type SaleField = "packageId" | "sourceEventId" | "occurredAt" | "clocks" | "quantityMl" | "sourceRevision" | "sourceRef";
export type SaleErrors = Partial<Record<SaleField, string>>;
export const SALE_KIND_WORDS: Record<SaleDraft["financialStatus"], string> = { sale: "Sale", void: "Void", refund: "Refund" };
/** Used when the details under "More details" are left alone or empty. */
export const DEFAULT_VERSION = "1", DEFAULT_SOURCE = "Entered by hand";
/** The order the fields are read in, so the first problem is the one a person meets first. */
export const SALE_FIELDS: readonly SaleField[] = ["packageId", "sourceEventId", "occurredAt", "clocks", "quantityMl", "sourceRevision", "sourceRef"];

const EARLIEST = Date.parse("2000-01-01T00:00:00Z");
const hidden = /[\u0000-\u001f\u007f]/;
export const FUTURE_TIME = "This time hasn’t happened yet. Choose a time in the past.";
export const SKIPPED_TIME = "The clocks went forward past this time, so it never happened. Choose another time.";
export const MOVED_TIME = "This device’s time zone changed before this time was settled. Choose the date and time again.";

export function saleTimeError(iso: string, now: number): string | undefined {
  const at = readInstant(iso);
  const problem = localTimeProblem(iso);
  if (problem === "moved") return MOVED_TIME;
  if (problem === "skipped") return SKIPPED_TIME;
  if (Number.isNaN(at)) return "Choose the date and time of the sale.";
  if (at > now) return FUTURE_TIME;
  if (at < EARLIEST) return "Check the year.";
  return undefined;
}

/** What to do when a till starts its numbers again, so a real sale isn't left out or entered as a new version. */
export const DIFFERENT_SALE = "If it is a different sale with the same number, add the date to the number, for example 42 22-Dec-2026.";

/** The text a draft kept, when the server takes it as it is; otherwise the same moment in the form it takes. */
function sentTime(value: string): string {
  const taken = posObservationSchema.shape.occurredAt.safeParse(value).success && !/\.\d{7}/.test(value);
  return taken ? value : new Date(readInstant(value)).toISOString();
}

/** Every version entered by hand and already saved under this till number, among the records on screen. */
export function savedVersions(observations: PosWorkspace["observations"], tillNumber: string) {
  const number = tillNumber.trim();
  return number ? observations.filter(o => o.sourceSystem === "manual_pos" && o.sourceEventId === number) : [];
}

type SentSale = Pick<Extract<PosRequest["command"], { kind: "observe" }>, "packageId" | "sourceEventId" | "sourceRevision" | "quantityMl" | "financialStatus" | "occurredAt" | "sourceRef">;
/** Whether the form still holds exactly the sale that was sent, with nothing edited since. */
export function isSentSale(draft: SaleDraft, sent: SentSale) {
  return draft.packageId === sent.packageId && draft.sourceEventId.trim() === sent.sourceEventId && draft.financialStatus === sent.financialStatus
    && (draft.sourceRevision.trim() || DEFAULT_VERSION) === sent.sourceRevision && (draft.sourceRef.trim() || DEFAULT_SOURCE) === sent.sourceRef
    && Number(draft.quantityMl) === sent.quantityMl && readInstant(draft.occurredAt) === readInstant(sent.occurredAt);
}

/**
 * What stays in the forms once a saved result is put away. Only details that are already saved are
 * emptied: anything a person has typed or chosen since is kept.
 */
export function withoutSent(draft: SaleDraft, sent: PosRequest["command"], saved: PosWorkspace["observations"]): SaleDraft {
  const match = { observationId: draft.observationId, physicalEventId: draft.physicalEventId };
  const matched = sent.kind === "link" && match.observationId === sent.observationId && match.physicalEventId === sent.physicalEventId;
  const recorded = sent.kind === "observe" && isSentSale(draft, sent) || saved.some(o => o.sourceSystem === "manual_pos" && isSentSale(draft, o));
  return { ...(recorded ? emptyPosDraft() : draft), ...(matched ? { observationId: null, physicalEventId: null } : match) };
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
  else if (localTimeProblem(draft.occurredAt) === "repeated") errors.clocks = "Say if this was before or after the clocks went back.";
  if (quantityMl < 1 || quantityMl > 30_000) errors.quantityMl = "Enter a whole number of ml from 1 to 30,000.";
  if (hidden.test(sourceRevision)) errors.sourceRevision = "Type the version again. It has a character that can’t be saved.";
  if (hidden.test(sourceRef)) errors.sourceRef = "Type where it came from again. It has a character that can’t be saved.";
  const occurredAt = time || errors.clocks ? "" : sentTime(draft.occurredAt);
  return { errors, first: SALE_FIELDS.find(field => errors[field]), values: { sourceEventId, sourceRevision, sourceRef, quantityMl, occurredAt } };
}

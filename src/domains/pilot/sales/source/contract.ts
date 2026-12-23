import { z } from "zod";
import { custodyId } from "@/domains/custody/contract";
import { validPosCsvTime } from "@/domains/pilot/pos/import-csv";

/**
 * What a till tells Terroir, whichever till it is. A sales source only reports sales: it never changes stock.
 * A connector returns these lines; the sales-file reader produces the same shape.
 */
const text = (max: number) => z.string().min(1).max(max)
  .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/.test(value));
export const salesInstantSchema = z.string().refine(validPosCsvTime, "Use a UTC time, YYYY-MM-DDTHH:mm:ssZ.");

export const SALES_STATUSES = ["sale", "void", "refund"] as const;
export type SalesStatus = (typeof SALES_STATUSES)[number];
/** "serving" is one of whatever the till item is, when the till does not say glass or bottle. "ml" is a measure. */
export const SALES_UNITS = ["glass", "bottle", "serving", "ml"] as const;
export type SalesUnit = (typeof SALES_UNITS)[number];
export const MAX_SERVINGS_PER_LINE = 500;
export const MAX_ML_PER_LINE = 30_000;
export const maxQuantity = (unit: SalesUnit) => (unit === "ml" ? MAX_ML_PER_LINE : MAX_SERVINGS_PER_LINE);

export const MAX_PRICE_MINOR = 1_000_000_000;
export const unitPriceSchema = z.strictObject({
  amountMinor: z.number().int().min(0).max(MAX_PRICE_MINOR),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

const lineFields = {
  /** "source" when the till supplied the id; "derived" when Terroir worked it out from the line's own content. */
  idOrigin: z.enum(["source", "derived"]),
  revision: text(100),
  /** Only when the till supplies an order. Never inferred from the revision text or the import time. */
  revisionSequence: z.number().int().min(0).max(2_147_483_647).optional(),
  itemKey: text(200),
  /** "label" when the till has no item code and the item's name stands in for it. */
  itemKeyOrigin: z.enum(["source", "label"]),
  itemLabel: text(200),
  quantity: z.number().int().min(1).max(MAX_ML_PER_LINE),
  unit: z.enum(SALES_UNITS),
  status: z.enum(SALES_STATUSES),
  occurredAt: salesInstantSchema,
  unitPrice: unitPriceSchema.optional(),
};

/** "#" is kept for the serving suffix, so a source id never holds one. Build ids with `sourceLineId`. */
export const MAX_LINE_ID = 190;
const baseId = text(MAX_LINE_ID).refine((value) => !value.includes("#"));

/** One line of a check as the till reports it. `sourceEventId` identifies the check and the line together. */
export const salesLineSchema = z.strictObject({ sourceEventId: baseId, ...lineFields })
  .refine((line) => line.quantity <= maxQuantity(line.unit), "Too many servings on one line.");
export type SalesLine = z.infer<typeof salesLineSchema>;

/**
 * One serving of a line. `sourceEventId` is the line's id plus "#1", "#2" and so on.
 * A later revision replaces every serving that shares its `sourceLineId`: a line corrected from two glasses to one
 * has no "#2" in the new revision, so replacing serving by serving would leave the old second glass behind.
 */
export const salesServingSchema = z.strictObject({
  sourceEventId: text(200).refine((value) => /^[^#]+#[1-9]\d*$/.test(value)),
  sourceLineId: baseId,
  servingNumber: z.number().int().min(1).max(MAX_SERVINGS_PER_LINE),
  servingCount: z.number().int().min(1).max(MAX_SERVINGS_PER_LINE),
  ...lineFields,
}).refine((serving) => serving.sourceEventId === `${serving.sourceLineId}#${serving.servingNumber}` && serving.servingNumber <= serving.servingCount
  && (serving.unit === "ml" ? serving.servingCount === 1 : serving.quantity === 1), "The serving does not match its line.");
export type SalesServing = z.infer<typeof salesServingSchema>;

export const salesRequestSchema = z.strictObject({
  venueId: custodyId,
  /** Included. */
  from: salesInstantSchema,
  /** Not included, so back-to-back windows never overlap. */
  to: salesInstantSchema,
  cursor: z.string().min(1).max(2_000).nullable(),
}).refine((request) => Date.parse(request.from) < Date.parse(request.to), "The end must be after the start.");
export type SalesRequest = z.infer<typeof salesRequestSchema>;

export const salesPageSchema = z.strictObject({
  lines: z.array(salesLineSchema).max(1_000),
  nextCursor: z.string().min(1).max(2_000).nullable(),
});
export type SalesPage = z.infer<typeof salesPageSchema>;

export interface SalesSource {
  /**
   * One page of the lines that happened in [from, to). A page may be delivered more than once,
   * so callers match on `sourceEventId` and `revision`; `readAllSales` does that.
   */
  listSales(request: SalesRequest): Promise<SalesPage>;
}

export type SalesSourceErrorCode =
  | "invalid_request" | "wrong_venue" | "invalid_cursor" | "invalid_page" | "conflicting_line" | "too_many_pages";
const ERROR_WORDS: Record<SalesSourceErrorCode, string> = {
  invalid_request: "The period to read is not valid. Choose a start and an end.",
  wrong_venue: "This till belongs to another venue.",
  invalid_cursor: "The till could not continue from where the last read stopped. Start the read again.",
  invalid_page: "The till sent sales that could not be read. Nothing was taken from this read.",
  conflicting_line: "The till sent two different versions of the same sale. Nothing was taken from this read.",
  too_many_pages: "There are too many sales in this period. Choose a shorter one.",
};
export class SalesSourceError extends Error {
  constructor(readonly code: SalesSourceErrorCode) {
    super(ERROR_WORDS[code]);
    this.name = "SalesSourceError";
  }
}

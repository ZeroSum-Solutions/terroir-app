import { z } from "zod";

import { priceCurrencySchema, priceMinorPattern } from "./money";

/**
 * Selling prices (migrations 0181 and 0185). A wine with no entry in `prices` has no price yet; `current.amountMinor: null`
 * (owners only) means it is no longer sold that way. `next` and `newestPriceId` are given to owners only.
 */
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const instant = z.string().refine((value) => Number.isFinite(Date.parse(value)));
export const PRICE_READ_LIMIT = 200;
export const PRICE_SAVE_LIMIT = 100;
export const POUR_ML = { min: 10, max: 2000 } as const;
export const taxBasisSchema = z.enum(["before_tax", "includes_tax"]);
export type TaxBasis = z.infer<typeof taxBasisSchema>;
const servingSchema = z.enum(["bottle", "glass"]);
const pourSchema = z.number().int().min(POUR_ML.min).max(POUR_ML.max).nullable();
const amountSchema = z.string().regex(priceMinorPattern);
const servingFits = (value: { serving: string; pourMl: number | null }) => (value.serving === "glass") === (value.pourMl !== null);

export const priceVersionSchema = z.object({
  priceId: UUID, amountMinor: amountSchema.nullable(), currency: priceCurrencySchema.nullable(), taxBasis: taxBasisSchema.nullable(), from: instant,
}).strict().refine((value) => (value.amountMinor === null) === (value.currency === null) && (value.amountMinor === null) === (value.taxBasis === null));
export type PriceVersion = z.infer<typeof priceVersionSchema>;

export const priceSeriesSchema = z.object({
  packageId: UUID, serving: servingSchema, pourMl: pourSchema, newestPriceId: UUID.nullable(),
  current: priceVersionSchema.nullable(), next: priceVersionSchema.nullable(),
}).strict().refine(servingFits);
export type PriceSeries = z.infer<typeof priceSeriesSchema>;

export const winePricesSchema = z.object({
  version: z.literal(1), businessId: UUID, venueId: UUID, currency: priceCurrencySchema.nullable(), timeZone: z.string().nullable(),
  canEdit: z.boolean(), readAt: instant, prices: z.array(priceSeriesSchema),
}).strict();
export type WinePrices = z.infer<typeof winePricesSchema>;

/** What this page's own person and venue were, on every answer the browser gets. */
export const pricesAnswerSchema = winePricesSchema.extend({ accountId: UUID }).strict();
export type PricesAnswer = z.infer<typeof pricesAnswerSchema>;

/** Both ids the person saw: the newest row, and the one in effect. A planned price that starts meanwhile changes only the second. */
export const priceLineSchema = z.object({
  approvalId: UUID, serving: servingSchema, pourMl: pourSchema, expectedPriceId: UUID.nullable(), expectedCurrentPriceId: UUID.nullable(),
  amountMinor: amountSchema.nullable(), taxBasis: taxBasisSchema.nullable(),
  startsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).nullable(),
}).strict().refine(servingFits).refine((line) => (line.amountMinor === null) === (line.taxBasis === null));
export type PriceLine = z.infer<typeof priceLineSchema>;

export const setPricesRequestSchema = z.object({
  requestKey: UUID, accountId: UUID, businessId: UUID, venueId: UUID, currency: priceCurrencySchema,
  /** The time zone the person saw next to a later start. */
  timeZone: z.string().min(1).max(64).nullable(),
  lines: z.array(priceLineSchema).min(1).max(PRICE_SAVE_LIMIT),
}).strict().refine((request) => request.timeZone !== null || request.lines.every((line) => line.startsAt === null));
export type SetPricesRequest = z.infer<typeof setPricesRequestSchema>;

export const setPricesResultSchema = z.object({
  version: z.literal(1), kind: z.literal("set_prices"), businessId: UUID, venueId: UUID, currency: priceCurrencySchema,
  lines: z.array(z.object({ packageId: UUID, serving: servingSchema, pourMl: pourSchema, priceId: UUID.nullable(), outcome: z.enum(["saved", "unchanged"]) }).strict()
    .refine(servingFits).refine((line) => line.outcome === "unchanged" || line.priceId !== null)).min(1),
  replayed: z.boolean(),
}).strict();
export const savedPricesSchema = setPricesResultSchema.extend({ accountId: UUID }).strict();
export type SavedPrices = z.infer<typeof savedPricesSchema>;

const rounded = z.object({ profitMinor: z.string().regex(/^-?[0-9]+$/), marginPercent: z.string(), costPercent: z.string() }).strict();
export const marginRowSchema = z.object({
  packageId: UUID, serving: servingSchema, pourMl: pourSchema,
  /** The price this margin was worked out on. It is shown only beside that same price. */
  priceId: UUID,
  priceMinor: amountSchema, currency: priceCurrencySchema, priceFrom: instant,
  cost: z.object({ amountMinor: z.string().regex(/^[0-9]+$/), currency: z.string().regex(/^[A-Z]{3}$/), receivedAt: instant }).strict().nullable(),
  margin: z.discriminatedUnion("state", [
    rounded.extend({ state: z.literal("known") }).strict(),
    z.object({ state: z.literal("unavailable"), reason: z.enum(["no_price", "no_cost", "costs_differ", "currency_mismatch", "tax_included", "invalid_size"]) }).strict(),
  ]),
}).strict();
export type MarginRow = z.infer<typeof marginRowSchema>;
/** Only ever built for someone with view_cost. */
export const marginsSchema = z.object({ version: z.literal(1), accountId: UUID, businessId: UUID, venueId: UUID, readAt: instant, rows: z.array(marginRowSchema) }).strict();
export type Margins = z.infer<typeof marginsSchema>;

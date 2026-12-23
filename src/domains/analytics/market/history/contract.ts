import { z } from "zod";

import { custodyId, custodyScopeSchema } from "@/domains/custody/contract";

/**
 * What the purchasing read answers: per package, how much was used, what is on
 * hand, how long it lasts and, only for a caller who may see cost, what its
 * cost did. Every figure that cannot be computed is a named state, never a
 * zero, an infinity or a missing field.
 */

export const DEFAULT_WINDOW_DAYS = 28;
/** A day here is 24 hours back from the read: venues store no time zone, so no calendar day is claimed. */
export const DAY_MS = 86_400_000;
/** Below this many days of venue history no days-of-supply figure is given. */
export const MIN_HISTORY_DAYS = 14;

export const windowDaysSchema = z.union([z.literal(7), z.literal(28), z.literal(90)]);
export type WindowDays = z.infer<typeof windowDaysSchema>;

const instant = z.string().datetime({ offset: true });
const count = z.number().int().min(0);
const minor = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);

const costPointSchema = z.strictObject({
  amountMinor: minor, currency: z.string().regex(/^[A-Z]{3}$/), receiptId: custodyId,
  /** When the delivery arrived. A corrected receipt keeps the date of the delivery it corrects. */
  receivedAt: instant,
});
export type CostPoint = z.infer<typeof costPointSchema>;

export const costMovementSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("no_cost") }),
  z.strictObject({ state: z.literal("no_comparison"), latest: costPointSchema }),
  z.strictObject({ state: z.literal("currency_mismatch"), latest: costPointSchema, previous: costPointSchema }),
  z.strictObject({
    state: z.literal("compared"), latest: costPointSchema, previous: costPointSchema,
    changeMinor: z.string().regex(/^(0|-?[1-9][0-9]{0,18})$/),
    /** Signed, one decimal place. Null when the previous cost was zero, which has no percentage. */
    changePercent: z.string().regex(/^-?[0-9]+\.[0-9]$/).nullable(),
  }),
]);
export type CostMovement = z.infer<typeof costMovementSchema>;

export const onHandSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("known"), ml: count, sealedPackages: count, openMl: count }),
  z.strictObject({ state: z.literal("unknown") }),
]);
export type OnHand = z.infer<typeof onHandSchema>;

/**
 * Set when the real figure is above zero but under 0.1. The number beside it is
 * then 0.1 and reads "less than 0.1": a plain 0 always means none at all.
 */
const underOneTenth = z.literal(true).optional();

export const daysOfSupplySchema = z.discriminatedUnion("state", [
  /**
   * Rounded down to one decimal place, so the figure never promises more than
   * the stock covers. Zero only when nothing is left; see `underOneTenth`.
   */
  z.strictObject({ state: z.literal("known"), days: z.number().finite().min(0), underOneTenth }),
  z.strictObject({ state: z.literal("no_usage") }),
  z.strictObject({ state: z.literal("not_enough_history") }),
  z.strictObject({ state: z.literal("stock_unknown") }),
]);
export type DaysOfSupply = z.infer<typeof daysOfSupplySchema>;

export const purchasingRowSchema = z.strictObject({
  packageId: custodyId, wineId: custodyId, producerName: z.string(), wineName: z.string(),
  vintageKind: z.enum(["unknown", "non_vintage", "year"]), vintageYear: z.number().int().nullable(),
  volumeMl: z.number().int().min(1),
  windowStart: instant, windowEnd: instant, asOf: instant,
  /** First delivery that still stands; null when every receipt of this package was reversed. */
  firstReceivedAt: instant.nullable(),
  usageMl: count,
  wasteMl: count,
  /** Signed: what counts added or took away. Never part of usage. */
  countAdjustmentMl: z.number().int(),
  /** Null without enough venue history. `overDays` is the part of the window this package was in the venue. */
  averageDaily: z.strictObject({ ml: z.number().finite().min(0), underOneTenth, overDays: z.number().finite().positive() }).nullable(),
  onHand: onHandSchema,
  daysOfSupply: daysOfSupplySchema,
  evidence: z.strictObject({
    /**
     * Pours and waste entries still standing after undos; `undone` counts the
     * ones an undo took back in full. The ledger records only full undos. A
     * partial one would lower the volume and leave its entry counted as standing.
     */
    pours: count, wastes: count, undone: count,
    /** Counts that changed the recorded stock. */
    countAdjustments: count,
    /** Receipts not reversed, whenever they arrived. */
    receipts: count,
  }),
  /** Present only for a caller allowed to see cost. */
  cost: costMovementSchema.optional(),
});
export type PurchasingRow = z.infer<typeof purchasingRowSchema>;

const windowSchema = z.strictObject({ days: windowDaysSchema, start: instant, end: instant });
const envelope = {
  actorUserId: custodyId, scope: custodyScopeSchema,
  context: z.strictObject({ businessName: z.string().min(1), venueName: z.string().min(1) }),
  window: windowSchema, asOf: instant,
};
export const purchasingResponseSchema = z.discriminatedUnion("status", [
  z.strictObject({
    ...envelope, status: z.literal("available"),
    /** The venue's first standing delivery, or null before one. */
    historyStart: instant.nullable(),
    rows: z.array(purchasingRowSchema),
  }),
  z.strictObject({
    ...envelope, status: z.literal("unavailable"),
    /** `records_changed`: the ledger moved during the read, twice, so its parts do not describe one moment. */
    reason: z.enum(["too_much_history", "records_changed"]), message: z.string().min(1),
  }),
]);
export type PurchasingResponse = z.infer<typeof purchasingResponseSchema>;

/**
 * The ledger facts do not fit together. The caller reports the read as
 * unavailable; no figure is guessed. `facts_inconsistent` means one fact names a
 * record another read did not return, which is what a write between two reads
 * looks like, so that read is worth repeating.
 */
export class PurchasingHistoryError extends Error {
  constructor(readonly code: "event_volume_invalid" | "facts_inconsistent" | "undo_invalid" | "cost_invalid") {
    super(code);
    this.name = "PurchasingHistoryError";
  }
}

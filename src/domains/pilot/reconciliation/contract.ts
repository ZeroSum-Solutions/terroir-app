import { z } from "zod";
import { custodyId, custodyScopeSchema, wholeMl } from "../../custody/contract";
import { sealedSnapshotSchema } from "../../custody/count-session";
import { stockDisplayRowSchema } from "../../custody/stock-projection";
import { posEventSchema, posLinkSchema, posObservationSchema } from "../pos/contract";
import { receiveCommandSchema } from "../receiving/receipt-command";

export function micros(value: string): bigint {
  const fraction = value.match(/\.(\d+)/)?.[1] ?? "";
  return BigInt(Date.parse(value)) * BigInt(1000) + BigInt(fraction.padEnd(6, "0").slice(3));
}

/** One spelling per instant: UTC with six fractional digits. */
export function canonicalInstant(value: string): string {
  const fraction = value.match(/\.(\d+)/)?.[1] ?? "";
  return `${new Date(Date.parse(value)).toISOString().slice(0, -1)}${fraction.padEnd(6, "0").slice(3)}Z`;
}

// Preserve PostgreSQL microseconds. Date.parse alone would include rows just
// after cutoff. Require explicit seconds and never round higher precision.
// Every instant leaves parsing in its canonical spelling.
const instant = posObservationSchema.shape.occurredAt
  .regex(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/)
  .refine(value => Number.isFinite(Date.parse(value)))
  .transform(canonicalInstant);

const identity = {
  packageId: custodyId, wineId: custodyId,
  vintageYear: stockDisplayRowSchema.shape.vintageYear,
  packageVolumeMl: receiveCommandSchema.shape.packageVolumeMl,
};
const inventory = { sealedPackageCount: sealedSnapshotSchema.shape.packageCount, openMl: wholeMl };
const countSchema = z.strictObject({
  ...inventory, sessionId: custodyId, countedAt: instant,
  // One wine counted in parts can hold more than one session of 100 lines.
  eventIds: z.array(custodyId).min(1).max(1_000),
});
const row = { id: custodyId, packageId: custodyId, occurredAt: instant };
const packageCount = receiveCommandSchema.shape.packageCount;
const movementSchema = z.discriminatedUnion("kind", [
  // One row per receipt line. A reversal names the line it reverses.
  z.strictObject({ ...row, kind: z.literal("receive"), packageCount }),
  // Booked at occurredAt (commercial), in custody at receivedAt (physical).
  z.strictObject({ ...row, kind: z.literal("transfer_in"), packageCount, receivedAt: instant.nullable() }),
  z.strictObject({ ...row, kind: z.literal("transfer_out"), packageCount }),
  // Required binding. The ID of the physical waste event this loss documents,
  // or, for a comp served as a glass, the pour that served it, or null for a
  // standalone loss that no physical event records. A bound loss never deducts
  // physically: its event does, exactly once. A comp bound to a pour deducts
  // commercially, because a pour does not. Each side applies in its own window,
  // and a window holding only one side names the other as a timing difference.
  z.strictObject({
    ...row, kind: z.enum(["waste", "breakage", "comp"]), quantityMl: wholeMl.min(1),
    physicalEventId: custodyId.nullable(),
  }),
  z.strictObject({ ...row, kind: z.literal("correction"), deltaMl: z.int().refine(value => value !== 0) }),
  z.strictObject({ ...row, kind: z.literal("reverse"), reversesMovementId: custodyId }),
]);
const physical = posEventSchema.omit({ undone: true, comped: true }).extend({ occurredAt: instant });
const eventSchema = z.discriminatedUnion("kind", [
  // A write-off ends its bottle, and no count can hold an ended bottle.
  physical.extend({ kind: z.enum(["pour", "waste"]), endedBottle: z.literal(true).optional() }),
  physical.extend({ kind: z.literal("undo"), reversesEventId: custodyId }),
]);
// The mapping already resolved package and ml. Its version does not feed the
// calculation, so the core does not take it.
const observationSchema = posObservationSchema.extend({
  occurredAt: instant, recordedAt: instant,
  // A reviewed suspicion about two distinct accepted sales, never a replay.
  possibleDuplicateOf: custodyId.nullable(),
  // False for a sale no void or refund may be paired with, because the adapter
  // knows its records are incomplete or disputed in rows it cannot pass here.
  returnable: z.literal(false).optional(),
  // True when another version of the same till record names a package this input
  // leaves out. Which version is true is unknown, so the sale explains nothing.
  disputed: z.literal(true).optional(),
});
const abstentionSchema = posObservationSchema.pick({
  id: true, sourceSystem: true, sourceEventId: true, sourceRevision: true, financialStatus: true,
}).extend({
  occurredAt: instant, reason: z.string().trim().min(1).max(1000),
  // Optional independent evidence. A label or amount alone cannot identify a package.
  hint: z.strictObject({ id: custodyId, packageId: custodyId, quantityMl: posObservationSchema.shape.quantityMl }).nullable(),
});

/**
 * A window runs from openingAt (exclusive) to cutoff (inclusive), compared to
 * the microsecond. A row applies its effect only inside the window. Rows at or
 * before openingAt are referenced originals: they are validated and may be cited
 * as evidence, but apply nothing. Rows after cutoff are evidence only.
 */
const header = { scope: custodyScopeSchema, openingAt: instant, cutoff: instant };
export const reconciliationInputSchema = z.strictObject({
  ...header,
  packages: z.array(z.strictObject({
    // Opening is the stock established by the previous count at openingAt:
    // the counted quantity at the previous cutoff. For a first window the
    // adapter supplies the balance as of openingAt.
    ...identity, opening: z.strictObject(inventory), count: countSchema,
  })).min(1).max(1000),
  movements: z.array(movementSchema).max(10000),
  observations: z.array(observationSchema).max(10000),
  unmapped: z.array(abstentionSchema).max(10000),
  events: z.array(eventSchema).max(10000),
  links: z.array(posLinkSchema.extend({ linkedAt: instant })).max(10000),
  // Wines of a count session with a package this window leaves out: refused,
  // never counted, or compared over other dates. It could be the other half of
  // a swap, so none is offered in that wine and session. A package whose own
  // refund or matched sale is unclear withholds the swap without being named here.
  unavailableCounts: z.array(z.strictObject({ wineId: custodyId, sessionId: custodyId })).max(1000).optional(),
});
export type ReconciliationInput = z.infer<typeof reconciliationInputSchema>;

// Priority, then the originating row ID within each class. The first seven name
// timing differences across a window boundary that a recorded link, comp
// binding, reversal or arrival proves. The specification's seven kinds follow
// in its order.
export const priority = [
  "sale_in_earlier_window", "comp_in_earlier_window", "pour_in_earlier_window", "pour_after_cutoff",
  "receipt_reversed_after_cutoff", "reversal_of_earlier_window", "transfer_booked_in_earlier_window",
  "unmatched_pour", "void_or_refund", "duplicate_import", "late_receipt",
  "transfer_not_received", "unmapped_sale", "wrong_package_or_vintage",
] as const;
const candidateSchema = z.strictObject({
  kind: z.enum(priority), evidenceIds: z.array(custodyId).min(1).max(2_000), attributedMl: z.int(),
});
const effectSchema = z.strictObject({
  id: custodyId,
  kind: z.enum(["receive", "transfer_in", "transfer_out", "waste", "breakage", "comp",
    "correction", "reverse", "sale", "void", "refund", "pour", "undo"]),
  commercialDeltaMl: z.int(), physicalDeltaMl: z.int(),
  reversesId: custodyId.nullable(), documentsId: custodyId.nullable(),
});
const balanceSchema = z.strictObject({
  status: z.literal("available"), ...identity, count: countSchema,
  openingMl: z.int().nonnegative(), commercialMl: z.int(), physicalMl: z.int(),
  expectedMl: z.int(), countedMl: z.int().nonnegative(), varianceMl: z.int(),
  effects: z.array(effectSchema).max(30000),
  links: z.array(posLinkSchema.extend({ linkedAt: instant, reversed: z.boolean() })).max(10000),
  // A package row gets at most one candidate per movement, event and hinted
  // unmapped line of that package, two per observation, and one swap. Any
  // input whose movements + events + hinted unmapped lines + 2 × observations
  // per package is at most 40,000 therefore fits. A larger input that would
  // exceed the cap is refused as inconsistent_result, never truncated.
  candidates: z.array(candidateSchema).max(40001), unexplainedMl: z.int(),
}).refine(row => {
  const attributed = row.candidates.reduce((sum, item) => sum + BigInt(item.attributedMl), BigInt(0));
  return row.expectedMl === row.commercialMl
    && BigInt(row.countedMl) - BigInt(row.expectedMl) === BigInt(row.varianceMl)
    && attributed + BigInt(row.unexplainedMl) === BigInt(row.varianceMl);
}, "Inconsistent reconciliation totals");
// No balance, variance or candidate exists on an unavailable row, so it cannot
// be read as a zero variance.
const unavailableSchema = z.strictObject({
  status: z.literal("unavailable"), ...identity, count: countSchema,
  reason: z.literal("ambiguous_revision"), evidenceIds: z.array(custodyId).min(1).max(20000),
});
const exceptionSchema = z.strictObject({
  reason: z.literal("ambiguous_revision"),
  evidenceIds: z.array(custodyId).min(2).max(20000), packageIds: z.array(custodyId).max(1000),
});

export const reconciliationResultSchema = z.strictObject({
  ...header, inputSha256: z.string().regex(/^[0-9a-f]{64}$/),
  rows: z.array(z.discriminatedUnion("status", [balanceSchema, unavailableSchema])).min(1).max(1000),
  unmapped: z.array(abstentionSchema).max(10000),
  exceptions: z.array(exceptionSchema).max(20000),
});
export type Balance = z.infer<typeof balanceSchema>;
export type Unavailable = z.infer<typeof unavailableSchema>;
export type VenueException = z.infer<typeof exceptionSchema>;
export type ReconciliationResult = z.infer<typeof reconciliationResultSchema>;

export class ReconciliationError extends Error {
  constructor(readonly code:
    | "invalid_input" | "invalid_window" | "conflicting_identity" | "unknown_package"
    | "count_cutoff_mismatch" | "invalid_reversal" | "invalid_link" | "invalid_transfer"
    | "invalid_bottle" | "invalid_loss_binding" | "duplicate_revision" | "invalid_duplicate"
    | "unsafe_total" | "inconsistent_result") {
    super(code);
    this.name = "ReconciliationError";
  }
}

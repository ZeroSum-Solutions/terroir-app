import { z } from "zod";
import { custodyId, custodyScopeSchema, wholeMl } from "../../custody/contract";
import { sealedSnapshotSchema } from "../../custody/count-session";
import { stockDisplayRowSchema } from "../../custody/stock-projection";
import { posEventSchema, posLinkSchema, posObservationSchema } from "../pos/contract";
import { receiveCommandSchema } from "../receiving/receipt-command";

// Preserve PostgreSQL microseconds. Date.parse alone would include rows just
// after cutoff. Require explicit seconds and never round higher precision.
const instant = posObservationSchema.shape.occurredAt
  .regex(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/)
  .refine(value => Number.isFinite(Date.parse(value)));

export function micros(value: string): bigint {
  const fraction = value.match(/\.(\d+)/)?.[1] ?? "";
  return BigInt(Date.parse(value)) * BigInt(1000) + BigInt(fraction.padEnd(6, "0").slice(3));
}

const identity = {
  packageId: custodyId, wineId: custodyId,
  vintageYear: stockDisplayRowSchema.shape.vintageYear,
  packageVolumeMl: receiveCommandSchema.shape.packageVolumeMl,
};
const inventory = { sealedPackageCount: sealedSnapshotSchema.shape.packageCount, openMl: wholeMl };
const countSchema = z.strictObject({
  ...inventory, sessionId: custodyId, countedAt: instant,
  eventIds: z.array(custodyId).min(1).max(100),
});
const row = { id: custodyId, packageId: custodyId, occurredAt: instant };
const packageCount = receiveCommandSchema.shape.packageCount;
const movementSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...row, kind: z.literal("receive"), packageCount }),
  z.strictObject({ ...row, kind: z.literal("transfer_in"), packageCount, receivedAt: instant.nullable() }),
  z.strictObject({ ...row, kind: z.literal("transfer_out"), packageCount }),
  // Standalone losses only. A physical waste event must never be supplied here too.
  z.strictObject({ ...row, kind: z.enum(["waste", "breakage", "comp"]), quantityMl: wholeMl.min(1) }),
  z.strictObject({ ...row, kind: z.literal("correction"), deltaMl: z.int().refine(value => value !== 0) }),
  z.strictObject({ ...row, kind: z.literal("reverse"), reversesMovementId: custodyId }),
]);
const physical = posEventSchema.omit({ undone: true }).extend({ occurredAt: instant });
const eventSchema = z.discriminatedUnion("kind", [
  physical.extend({ kind: z.enum(["pour", "waste"]) }),
  physical.extend({ kind: z.literal("undo"), reversesEventId: custodyId }),
]);
const observationSchema = posObservationSchema.extend({
  occurredAt: instant, recordedAt: instant,
  mappingVersionId: custodyId.nullable(),
  // A reviewed suspicion about two distinct accepted sales, never a replay.
  possibleDuplicateOf: custodyId.nullable(),
});
const abstentionSchema = posObservationSchema.pick({
  id: true, sourceSystem: true, sourceEventId: true, sourceRevision: true, financialStatus: true,
}).extend({
  occurredAt: instant, reason: z.string().trim().min(1).max(1000),
  // Optional independent evidence. A label or amount alone cannot identify a package.
  hint: z.strictObject({ id: custodyId, packageId: custodyId, quantityMl: posObservationSchema.shape.quantityMl }).nullable(),
});

const header = { scope: custodyScopeSchema, cutoff: instant };
export const reconciliationInputSchema = z.strictObject({
  ...header,
  packages: z.array(z.strictObject({
    ...identity, opening: z.strictObject(inventory), count: countSchema,
  })).min(1).max(1000),
  movements: z.array(movementSchema).max(10000),
  observations: z.array(observationSchema).max(10000),
  unmapped: z.array(abstentionSchema).max(10000),
  events: z.array(eventSchema).max(10000),
  links: z.array(posLinkSchema.extend({ linkedAt: instant })).max(10000),
});
export type ReconciliationInput = z.infer<typeof reconciliationInputSchema>;

// Priority, then the originating row ID within each class.
export const priority = [
  "unmatched_pour", "void_or_refund", "duplicate_import", "late_receipt",
  "transfer_not_received", "unmapped_sale", "wrong_package_or_vintage",
] as const;
const candidateSchema = z.strictObject({
  kind: z.enum(priority), evidenceIds: z.array(custodyId).min(1).max(200), attributedMl: z.int(),
});
const effectSchema = z.strictObject({
  id: custodyId,
  kind: z.enum(["receive", "transfer_in", "transfer_out", "waste", "breakage", "comp",
    "correction", "reverse", "sale", "void", "refund", "pour", "undo"]),
  commercialDeltaMl: z.int(), physicalDeltaMl: z.int(), reversesId: custodyId.nullable(),
});
const balanceSchema = z.strictObject({
  ...identity, count: countSchema,
  openingMl: z.int().nonnegative(), commercialMl: z.int(), physicalMl: z.int(),
  expectedMl: z.int(), countedMl: z.int().nonnegative(), varianceMl: z.int(),
  effects: z.array(effectSchema).max(30000),
  links: z.array(posLinkSchema.extend({ reversed: z.boolean() })).max(10000),
  candidates: z.array(candidateSchema).max(40001), unexplainedMl: z.int(),
}).refine(row => {
  const attributed = row.candidates.reduce((sum, item) => sum + BigInt(item.attributedMl), BigInt(0));
  return row.expectedMl === row.commercialMl
    && BigInt(row.countedMl) - BigInt(row.expectedMl) === BigInt(row.varianceMl)
    && attributed + BigInt(row.unexplainedMl) === BigInt(row.varianceMl);
}, "Inconsistent reconciliation totals");

export const reconciliationResultSchema = z.strictObject({
  ...header, inputSha256: z.string().regex(/^[0-9a-f]{64}$/),
  rows: z.array(balanceSchema).min(1).max(1000),
  unmapped: z.array(abstentionSchema).max(10000),
});
export type Balance = z.infer<typeof balanceSchema>;
export type ReconciliationResult = z.infer<typeof reconciliationResultSchema>;

export class ReconciliationError extends Error {
  constructor(readonly code:
    | "invalid_input" | "conflicting_identity" | "unknown_package" | "count_cutoff_mismatch"
    | "invalid_reversal" | "invalid_link" | "invalid_transfer" | "invalid_bottle"
    | "duplicate_revision" | "ambiguous_revision" | "invalid_duplicate" | "unsafe_total") {
    super(code);
    this.name = "ReconciliationError";
  }
}

import { z } from "zod";

import { custodyId, custodyScopeSchema, expectedVersion, wholeMl } from "../contract";
import { physicalBottleSchema } from "../physical-command";

// Typed grams, at most one decimal place. Parse digits directly into integer
// decigrams (dg), never round user input. 50 kg is the input ceiling.
export const typedGramsSchema = z.string().max(7).regex(/^\d{1,5}(?:\.\d)?$/)
  .transform((text) => {
    const [grams, tenth = "0"] = text.split(".");
    return Number(grams) * 10 + Number(tenth);
  }).pipe(z.int().positive().max(500_000));

const closureDg = z.int().min(0).max(1_000); // 0 when absent, at most 100 g
const weighing = z.strictObject({
  bottleId: custodyId,
  readingId: custodyId,
  grams: typedGramsSchema,
  closureDg,
}).refine((value) => value.grams > value.closureDg);

function normalizeMass<T extends { grams: number }>({ grams, ...rest }: T) {
  return { ...rest, grossDg: grams };
}

const baseline = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("tare"), bottleId: custodyId,
    emptyDg: z.int().positive().max(500_000),
  }),
  z.strictObject({
    kind: z.literal("sealed"), bottleId: custodyId,
    recordedSealed: z.boolean(), statedMl: wholeMl.min(1),
    sealedDg: z.int().positive().max(500_000),
    corkAndCapsuleDg: closureDg,
  }),
]);

export const weightRequestSchema = z.strictObject({
  scope: custodyScopeSchema,
  bottle: physicalBottleSchema,
  wineType: z.enum(["dry", "sweet", "sparkling", "unknown"]),
  baseline: baseline.nullable(),
  previous: weighing.transform(normalizeMass),
  reading: weighing.safeExtend({ expectedVersion }).transform(normalizeMass),
  intent: z.enum(["observe", "absolute"]),
});

export type WeightRequest = z.input<typeof weightRequestSchema>;
export type ParsedWeight = z.output<typeof weightRequestSchema>;

// Calculations use mg and mg/ml. Round remaining volume once to whole ml,
// nearest with exact halves up. Subtract whole volumes for the pour.
const measurement = z.strictObject({
  readingId: custodyId, grossMg: z.int(), closureMg: z.int(), netMg: z.int(), remainingMl: wholeMl,
});

export const weightEvidenceSchema = z.strictObject({
  baseline,
  wineType: z.enum(["dry", "sweet", "sparkling"]),
  densityMgPerMl: z.int().positive(),
  fullLiquidMg: z.int().positive(),
  emptyMg: z.int().positive(),
  previous: measurement,
  reading: measurement,
  pourMl: wholeMl.min(1),
});

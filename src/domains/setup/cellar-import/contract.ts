import { z } from "zod";
import { SETUP_WINE_BATCH_LIMIT, setupNameSchema, vintageKindSchema } from "../onboarding-contract";

/** Bringing a whole cellar in from a file (migration 0221). The database checks all of this again. */
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const CELLAR_BOTTLES_MAX = 100_000;
export const CELLAR_COST_MAX = BigInt("10000000000");
const MINOR = /^(0|[1-9]\d{0,10})$/;
const minorSchema = z.string().refine((value) => MINOR.test(value) && BigInt(value) <= CELLAR_COST_MAX);

export const cellarLineSchema = z.object({
  row: z.number().int().min(1).max(1_048_576),
  producer: setupNameSchema,
  wine: setupNameSchema,
  vintageKind: vintageKindSchema,
  vintageYear: z.number().int().min(1800).max(2200).optional(),
  volumeMl: z.number().int().min(50).max(30_000),
  bottles: z.number().int().min(0).max(CELLAR_BOTTLES_MAX),
  costMinor: minorSchema.nullable(),
}).strict().refine((line) => (line.vintageKind === "year") === (line.vintageYear !== undefined));
export type CellarLine = z.infer<typeof cellarLineSchema>;

export const importCellarRequestSchema = z.object({
  businessId: UUID, venueId: UUID,
  fileSha256: z.string().regex(/^[0-9a-f]{64}$/),
  // Kept with each delivery, so it is cleaned rather than refused: a file name can hold anything.
  fileName: z.string().transform((name) => Array.from(name.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim()).slice(0, 200).join("").trim() || "Cellar list"),
  currency: z.string().regex(/^[A-Z]{3}$/),
  lines: z.array(cellarLineSchema).min(1).max(SETUP_WINE_BATCH_LIMIT)
    .refine((lines) => new Set(lines.map((line) => line.row)).size === lines.length),
}).strict();

export const importCellarResultSchema = z.object({
  version: z.literal(1), kind: z.literal("import_cellar"), businessId: UUID, venueId: UUID,
  lines: z.number().int().positive(), deliveries: z.number().int().nonnegative(), bottles: z.number().int().nonnegative(),
  /** Of those deliveries, how many an earlier send of the same file had saved already. */
  savedBefore: z.number().int().nonnegative(),
}).strict();
export type ImportCellarResult = z.infer<typeof importCellarResultSchema>;

const BODY_TARGET = 90_000;
/** Cuts the lines into sends: at most what one save takes, and well under the size one request may have. */
export function cellarBatches(lines: CellarLine[]): CellarLine[][] {
  const batches: CellarLine[][] = [];
  let size = Infinity;
  for (const line of lines) {
    const bytes = new TextEncoder().encode(JSON.stringify(line)).length + 1;
    if (size + bytes > BODY_TARGET || batches[batches.length - 1].length >= SETUP_WINE_BATCH_LIMIT) { batches.push([]); size = 0; }
    batches[batches.length - 1].push(line);
    size += bytes;
  }
  return batches;
}

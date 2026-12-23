import { z } from "zod";

/** Only what the screen shows. Kinds and reasons stay open text, so one the server adds later still reads in plain words. */
const recordSchema = z.object({ id: z.string(), kind: z.string(), label: z.string(), detail: z.string(), occurredAt: z.string().nullable() });
const windowSchema = z.object({
  openingAt: z.string().nullable(), cutoff: z.string(), openingBasis: z.string(), closingSessionIds: z.array(z.string()),
});
const wine = {
  packageId: z.string(), label: z.string(), citations: z.array(recordSchema),
  window: windowSchema.optional(), note: z.string().optional(),
};
const comparedSchema = z.object({
  ...wine, status: z.literal("available"),
  expected: z.number(), counted: z.number(), variance: z.number(), unexplained: z.number(), linkedCount: z.number(),
  candidates: z.array(z.object({ kind: z.string(), attributedMl: z.number() })),
});
const uncomparedSchema = z.object({
  ...wine, status: z.literal("unavailable"), counted: z.number().nullable(), reason: z.string(), message: z.string(),
});

export const varianceReviewSchema = z.object({
  isSyntheticDemo: z.boolean(), openingAt: z.string(), cutoff: z.string(), unavailableReason: z.string().optional(),
  /** Left out by sample data, which has every sale. */
  posIncluded: z.boolean().optional(), unmappedPos: z.object({ status: z.string() }).optional(),
  packages: z.array(z.discriminatedUnion("status", [comparedSchema, uncomparedSchema])),
});

export type VarianceReviewView = z.infer<typeof varianceReviewSchema>;
export type ComparedWine = z.infer<typeof comparedSchema>;
export type UncomparedWine = z.infer<typeof uncomparedSchema>;
export type VarianceWine = ComparedWine | UncomparedWine;
export type VarianceRecord = z.infer<typeof recordSchema>;

export type VarianceGroups = { short: ComparedWine[]; over: ComparedWine[]; uncompared: UncomparedWine[]; matching: ComparedWine[] };

/** Short first, biggest gap first; then over, biggest first. The rest read by name. */
export function groupWines(wines: readonly VarianceWine[]): VarianceGroups {
  const groups: VarianceGroups = { short: [], over: [], uncompared: [], matching: [] };
  for (const item of wines) {
    if (item.status === "unavailable") groups.uncompared.push(item);
    else (item.variance < 0 ? groups.short : item.variance > 0 ? groups.over : groups.matching).push(item);
  }
  const byName = (a: VarianceWine, b: VarianceWine) => a.label.localeCompare(b.label);
  groups.short.sort((a, b) => a.variance - b.variance || byName(a, b));
  groups.over.sort((a, b) => b.variance - a.variance || byName(a, b));
  groups.uncompared.sort(byName);
  groups.matching.sort(byName);
  return groups;
}

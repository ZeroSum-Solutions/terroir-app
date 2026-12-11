import { z } from "zod";
import { custodyId, custodyScopeSchema, parseContract } from "./contract";
import { stockIdentitySchema, stockObservationSchema } from "./stock-read";

export const historicalBottleSummarySchema = z.strictObject({
  bottleId: custodyId, lotId: custodyId, custodyLocationId: custodyId,
  status: z.enum(["sealed", "open", "closed"]), retired: z.boolean(),
  identity: stockIdentitySchema.refine(value => (value.vintageKind === "year") === (value.vintageYear !== null)),
});
export type HistoricalBottleSummary = z.infer<typeof historicalBottleSummarySchema>;
/** Lowercase fixed-width UUID text has the same ordering as PostgreSQL UUID bytes. */
export function compareBottleIds(left: string, right: string): number {
  const a = custodyId.parse(left), b = custodyId.parse(right);
  return a < b ? -1 : a > b ? 1 : 0;
}
export const historicalBottlePageSchema = z.strictObject({
  version: z.literal(1), actorUserId: custodyId, scope: custodyScopeSchema,
  after: custodyId.nullable(), bottles: z.array(historicalBottleSummarySchema).max(50),
  nextAfter: custodyId.nullable(), observation: stockObservationSchema,
}).superRefine((page, ctx) => {
  const invalidOrder = page.bottles.some((bottle, index) => {
    const previous = index === 0 ? page.after : page.bottles[index - 1].bottleId;
    return previous !== null && compareBottleIds(previous, bottle.bottleId) >= 0;
  });
  if (invalidOrder || page.nextAfter !== null && (page.bottles.length !== 50
    || page.nextAfter !== page.bottles.at(-1)?.bottleId)) {
    ctx.addIssue({ code: "custom", message: "Invalid historical bottle page cursor" });
  }
});
export type HistoricalBottlePage = z.infer<typeof historicalBottlePageSchema>;
export function parseHistoricalBottlePage(value: unknown): HistoricalBottlePage {
  return parseContract(historicalBottlePageSchema, value);
}

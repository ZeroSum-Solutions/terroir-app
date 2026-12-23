import {placeNameLength} from "./place-name";
import { z } from "zod";
import { custodyId, custodyScopeSchema, parseContract, wholeMl } from "./contract";
import { physicalBottleSchema } from "./physical-command";

export const stockIdentitySchema = z.object({
  wineId: custodyId, packageId: custodyId, producerName: z.string().max(300),
  wineName: z.string().min(1).max(300), vintageKind: z.enum(["unknown", "non_vintage", "year"]),
  vintageYear: z.number().int().min(1000).max(9999).nullable(), volumeMl: wholeMl.min(1),
}).strict();
export const locatedBottleSchema = z.strictObject({
  bottle: physicalBottleSchema, custodyLocationId: custodyId,
  locationLabel: placeNameLength, identity: stockIdentitySchema,
}).refine((row) => row.bottle.wineId === row.identity.wineId
  && row.bottle.capturedCapacityMl === row.identity.volumeMl);
export const stockLotSchema = z.strictObject({
  lotId: custodyId, tenantId: custodyId, venueId: custodyId, custodyLocationId: custodyId,
  locationLabel: placeNameLength, packageCount: wholeMl,
  packageVolumeMl: wholeMl.min(1), materializedCount: wholeMl, identity: stockIdentitySchema,
  /** When the delivery arrived. Left out by a read that doesn't carry it. */
  receivedAt: z.string().datetime({ offset: true }).optional(),
  /** Goes up with every change to this sealed total and never down, also when a later change brings the number back. Left out by a read that doesn't carry it. */
  postingVersion: z.number().int().nonnegative().optional(),
  /** Set up once and counted down to nothing since: no live bottle shows it, but a bottle found there can be counted.
   * Null when that couldn't be checked; left out when it was checked and never set up, or isn't in question. */
  setUpBefore: z.literal(true).nullable().optional(),
}).refine((row) => row.packageVolumeMl === row.identity.volumeMl);
export const stockObservationSchema = z.strictObject({
  startedAt: z.string().datetime({ offset: true }), completedAt: z.string().datetime({ offset: true }),
  consistency: z.literal("multiquery"),
}).refine((value) => Date.parse(value.completedAt) >= Date.parse(value.startedAt));
export type StockObservation = z.infer<typeof stockObservationSchema>;
/** The most bottles, or lot and place rows, one full stock read returns. */
export const STOCK_ROW_CAP = 10_000;
/** The most finished bottles one stock read adds by id. */
export const FINISHED_BOTTLES_MAX = 50;
/** Live bottles, or lot and place rows (empty ones included), are past the cap: trying again can't help, browsing in pages does. */
export class StockTooLargeError extends Error {
  constructor() { super("stock_projection_too_large"); this.name = "StockTooLargeError"; }
}
export const STOCK_TOO_LARGE_MESSAGE = "This venue has more stock records than this screen can load at once. Browse them page by page instead.";
export const EXPORT_TOO_LARGE_MESSAGE = "This venue has more stock records than one stock list can hold, so no file was made. Trying again won’t help. Stock itself is not affected.";
/** Who the refusal is for, so the paged stock browser can open in its place. */
export const stockTooLargeSchema = z.strictObject({ code: z.literal("stock_too_large"), message: z.string().min(1),
  actorUserId: custodyId, scope: custodyScopeSchema });
export const stockWorkspaceSchema = z.strictObject({
  actorUserId: custodyId, scope: custodyScopeSchema,
  context: z.strictObject({ businessName: z.string().min(1), venueName: z.string().min(1) }),
  // Live bottles stay within the cap (checked below); finished ones asked for by id come on top of it.
  bottles: z.array(locatedBottleSchema).max(STOCK_ROW_CAP + FINISHED_BOTTLES_MAX), lots: z.array(stockLotSchema).max(STOCK_ROW_CAP),
  observation: stockObservationSchema.optional(),
  /** Sealed and open bottles this read can't list, such as those at a place that was switched off. Null or left out: not checked. */
  unlistedBottles: z.number().int().nonnegative().nullable().optional(),
}).superRefine((workspace, ctx) => {
  const scope = workspace.scope;
  const finished = workspace.bottles.filter(({ bottle }) => bottle.status === "closed").length;
  if (workspace.bottles.length - finished > STOCK_ROW_CAP) ctx.addIssue({ code: "custom", message: "Too many live bottles" });
  if (workspace.bottles.some(({ bottle }) => bottle.tenantId !== scope.tenantId || bottle.venueId !== scope.venueId)
    || workspace.lots.some((lot) => lot.tenantId !== scope.tenantId || lot.venueId !== scope.venueId)
    || new Set(workspace.bottles.map(({ bottle }) => bottle.bottleId)).size !== workspace.bottles.length
    || new Set(workspace.lots.map((lot) => `${lot.lotId}:${lot.custodyLocationId}`)).size !== workspace.lots.length) {
    ctx.addIssue({ code: "custom", message: "Invalid scoped stock identities" });
  }
});
export type StockWorkspace = z.infer<typeof stockWorkspaceSchema>;
export type StockIdentity = z.infer<typeof stockIdentitySchema>;
export type LocatedBottle = z.infer<typeof locatedBottleSchema>;
export type StockLot = z.infer<typeof stockLotSchema>;
export function parseStockWorkspace(value: unknown): StockWorkspace {
  return parseContract(stockWorkspaceSchema, value);
}

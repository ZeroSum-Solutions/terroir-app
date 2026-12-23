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
}).refine((row) => row.packageVolumeMl === row.identity.volumeMl);
export const stockObservationSchema = z.strictObject({
  startedAt: z.string().datetime({ offset: true }), completedAt: z.string().datetime({ offset: true }),
  consistency: z.literal("multiquery"),
}).refine((value) => Date.parse(value.completedAt) >= Date.parse(value.startedAt));
export type StockObservation = z.infer<typeof stockObservationSchema>;
export const stockWorkspaceSchema = z.strictObject({
  actorUserId: custodyId, scope: custodyScopeSchema,
  context: z.strictObject({ businessName: z.string().min(1), venueName: z.string().min(1) }),
  bottles: z.array(locatedBottleSchema).max(10_000), lots: z.array(stockLotSchema).max(10_000),
  observation: stockObservationSchema.optional(),
}).superRefine((workspace, ctx) => {
  const scope = workspace.scope;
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

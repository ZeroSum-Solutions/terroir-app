import { batchReceiptSchema, batchRequestSchema, type BatchReceipt, type BatchRequest } from "./batch-move";
import type { StockIdentity, StockLot, StockWorkspace } from "./stock-read";
import { bottle, id, scope, user } from "./venue-place.fixtures.test-helper";

/** One wine (package 23) in bin 12: three set-up bottles of delivery 21, and delivery 25 with four not set up. */
export const wine: StockIdentity = { wineId: id(22), packageId: id(23), producerName: "Producer", wineName: "Wine", vintageKind: "non_vintage", vintageYear: null, volumeMl: 750 };
export const waitingLot = (lotId: string, packageCount: number, placeId = id(12)): StockLot => ({ lotId, tenantId: scope.tenantId, venueId: scope.venueId,
  custodyLocationId: placeId, locationLabel: "Bin", packageCount, packageVolumeMl: 750, materializedCount: 0, identity: wine });
export const stock = (lots: StockLot[] = [waitingLot(id(25), 4)], bottles = 3): StockWorkspace => ({
  actorUserId: user, scope, context: { businessName: "Business", venueName: "Venue" },
  bottles: Array.from({ length: bottles }, (_, index) => ({ bottle: { ...bottle, bottleId: id(200 + index) }, custodyLocationId: id(12), locationLabel: "Bin", identity: wine })),
  lots: [...(bottles ? [{ ...waitingLot(id(21), bottles), materializedCount: bottles }] : []), ...lots],
});
export const moveRequest: BatchRequest = batchRequestSchema.parse({ version: 1, actorUserId: user, scope, operationKey: id(60), action: "move", command: {
  version: 1, kind: "batch_move", packageId: id(23), sourcePlaceId: id(12), destinationPlaceId: id(13), quantity: 2, expectedSourceCount: 3, confirmsBottlesPresent: true } });
export const setupRequest: BatchRequest = batchRequestSchema.parse({ version: 1, actorUserId: user, scope, operationKey: id(61), action: "setup", command: { version: 1, lotIds: [id(25), id(26)] } });

/** The server's answer to a request. Each set-up delivery holds four bottles; the ones in `before` were set up already. */
export function batchReceipt(request: BatchRequest, options: { replayed?: boolean; before?: string[] } = {}): BatchReceipt {
  const base = { version: 1, operationKey: request.operationKey, ...request.scope, command: request.command, replayed: options.replayed ?? false };
  if (request.action === "move") return batchReceiptSchema.parse({ ...base, kind: "venue_sealed_batch_move", movedCount: request.command.quantity,
    moved: Array.from({ length: request.command.quantity }, (_, index) => ({ bottleId: id(200 + index), lotId: id(21), eventId: id(300 + index), movementId: id(400 + index) })) });
  const lots = request.command.lotIds.map(lotId => ({ lotId, bottleCount: 4, created: !options.before?.includes(lotId) }));
  return batchReceiptSchema.parse({ ...base, kind: "physical_materialize_batch", lots, createdBottles: lots.filter(lot => lot.created).length * 4 });
}
/** What POST /api/pilot/places/batch answers for a request body. */
export const batchAnswer = (body: string, options?: Parameters<typeof batchReceipt>[1]) => {
  const request = batchRequestSchema.parse(JSON.parse(body));
  return Response.json({ actorUserId: request.actorUserId, scope: request.scope, canonicalRequest: body, receipt: batchReceipt(request, options) });
};

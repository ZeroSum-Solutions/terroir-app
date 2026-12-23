import { z } from "zod";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";
import { canonicalPlaceName } from "./place-name";
import type { AvailabilityRow } from "./availability";
import type { StockLot, StockWorkspace } from "./stock-read";
import { venuePlacePath, type VenuePlacesWorkspace } from "./venue-place-contract";

/** Set up many received lots, or move many sealed bottles, as one stock operation (migration 0178). */
export const SETUP_LOTS_MAX = 50, SETUP_BOTTLES_MAX = 1000, MOVE_BOTTLES_MAX = 100;
export const DEFAULT_MOVE_REASON = "Put away";

/** The record accepts one spelling of a set of lots: sorted by id, each once. */
const sortedIds = (ids: readonly string[]) => ids.every((id, index) => index === 0 || ids[index - 1] < id);
export const setupCommandSchema = z.strictObject({
  version: z.literal(1), lotIds: z.array(custodyId).min(1).max(SETUP_LOTS_MAX).refine(sortedIds),
});
export const batchMoveCommandSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("batch_move"), packageId: custodyId, sourcePlaceId: custodyId, destinationPlaceId: custodyId,
  quantity: z.number().int().min(1).max(MOVE_BOTTLES_MAX), expectedSourceCount: z.number().int().min(1).max(999_999_999),
  reason: canonicalPlaceName.default(DEFAULT_MOVE_REASON), confirmsBottlesPresent: z.literal(true),
}).refine(command => command.sourcePlaceId !== command.destinationPlaceId && command.quantity <= command.expectedSourceCount);

const requestBase = { version: z.literal(1), actorUserId: custodyId, scope: custodyScopeSchema, operationKey: custodyId };
export const batchRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...requestBase, action: z.literal("setup"), command: setupCommandSchema }),
  z.strictObject({ ...requestBase, action: z.literal("move"), command: batchMoveCommandSchema }),
]);
export type BatchRequest = z.infer<typeof batchRequestSchema>;
export type BatchAction = BatchRequest["action"];
export const canonicalBatchRequest = (value: unknown) => JSON.stringify(batchRequestSchema.parse(value));

const receiptBase = { version: z.literal(1), operationKey: custodyId, actorId: custodyId, tenantId: custodyId, venueId: custodyId, replayed: z.boolean() };
export const batchReceiptSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...receiptBase, kind: z.literal("physical_materialize_batch"), command: setupCommandSchema,
    lots: z.array(z.strictObject({ lotId: custodyId, bottleCount: z.number().int().positive(), created: z.boolean() })).min(1).max(SETUP_LOTS_MAX),
    createdBottles: z.number().int().min(0).max(SETUP_BOTTLES_MAX) }),
  z.strictObject({ ...receiptBase, kind: z.literal("venue_sealed_batch_move"), command: batchMoveCommandSchema,
    movedCount: z.number().int().min(1).max(MOVE_BOTTLES_MAX),
    moved: z.array(z.strictObject({ bottleId: custodyId, lotId: custodyId, eventId: custodyId, movementId: custodyId })).min(1).max(MOVE_BOTTLES_MAX) }),
]);
export type BatchReceipt = z.infer<typeof batchReceiptSchema>;

const distinct = (values: readonly string[]) => new Set(values).size === values.length;
/** The receipt when it answers exactly this request, or null. */
export function matchBatchReceipt(request: BatchRequest, value: unknown): BatchReceipt | null {
  const parsed = batchReceiptSchema.safeParse(value);
  if (!parsed.success) return null;
  const receipt = parsed.data;
  if (receipt.operationKey !== request.operationKey || !sameScope(receipt, request.scope)
    || JSON.stringify(receipt.command) !== JSON.stringify(request.command)) return null;
  if (request.action === "setup") {
    return receipt.kind === "physical_materialize_batch"
      && JSON.stringify(receipt.lots.map(lot => lot.lotId)) === JSON.stringify(request.command.lotIds)
      && receipt.createdBottles === receipt.lots.reduce((sum, lot) => sum + (lot.created ? lot.bottleCount : 0), 0) ? receipt : null;
  }
  return receipt.kind === "venue_sealed_batch_move" && receipt.movedCount === request.command.quantity && receipt.moved.length === receipt.movedCount
    && distinct(receipt.moved.map(row => row.bottleId)) && distinct(receipt.moved.map(row => row.eventId))
    && distinct(receipt.moved.map(row => row.movementId)) ? receipt : null;
}

function notSetUp(data: StockWorkspace): StockLot[] {
  const known = new Set(data.bottles.map(row => row.bottle.lotId));
  return data.lots.filter(lot => lot.materializedCount === 0 && !known.has(lot.lotId) && lot.packageCount > 0);
}
const lotsOf = (request: BatchRequest | null) => new Set(request?.action === "setup" ? request.command.lotIds : []);
/** Received deliveries whose bottles do not exist one by one yet. Those in an unanswered request may, so they are left out. */
export function lotsToSetUp(data: StockWorkspace, pending: BatchRequest | null = null): StockLot[] {
  const unsure = lotsOf(pending);
  return notSetUp(data).filter(lot => lot.packageCount <= SETUP_BOTTLES_MAX && !unsure.has(lot.lotId));
}
/** Deliveries that this stock shows as not set up, but that an unanswered request may have set up. */
export function unconfirmedLots(data: StockWorkspace, pending: BatchRequest | null): StockLot[] {
  const unsure = lotsOf(pending);
  return unsure.size ? notSetUp(data).filter(lot => unsure.has(lot.lotId)) : [];
}
/** Only set-up bottles move, oldest delivery first. Says when one that isn't set up is older, or may be. Those in an unanswered request are left out. */
export function olderNotSetUp(data: StockWorkspace, packageId: string, placeId: string, pending: BatchRequest | null = null): "none" | "older" | "unknown" {
  const unsure = lotsOf(pending);
  const received = new Map(data.lots.map(lot => [lot.lotId, lot.receivedAt]));
  const ready = new Set(data.bottles.filter(row => row.identity.packageId === packageId && row.custodyLocationId === placeId && row.bottle.status === "sealed").map(row => row.bottle.lotId));
  let answer: "none" | "unknown" = "none";
  for (const lot of notSetUp(data)) {
    if (unsure.has(lot.lotId) || lot.identity.packageId !== packageId || lot.custodyLocationId !== placeId) continue;
    for (const lotId of ready) {
      const other = received.get(lotId);
      if (!lot.receivedAt || !other) answer = "unknown";
      else if (Date.parse(lot.receivedAt) < Date.parse(other)) return "older";
    }
  }
  return answer;
}
function setupBatches(lots: readonly StockLot[]): string[][] {
  const batches: string[][] = [];
  let bottles = 0;
  for (const lot of [...lots].sort((a, b) => a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0)) {
    const last = batches[batches.length - 1];
    if (last?.includes(lot.lotId)) continue;
    if (last && last.length < SETUP_LOTS_MAX && bottles + lot.packageCount <= SETUP_BOTTLES_MAX) { last.push(lot.lotId); bottles += lot.packageCount; }
    else { batches.push([lot.lotId]); bottles = lot.packageCount; }
  }
  return batches;
}
/** How many requests setting these up takes, so a person knows before pressing. */
export const setupSteps = (lots: readonly StockLot[]) => setupBatches(lots).length;
/** One request per 50 deliveries or 1000 bottles. Each request is all or nothing on its own. */
export function createSetupRequests(actorUserId: string, scope: CustodyScope, lots: readonly StockLot[], uuid: () => string): BatchRequest[] {
  return setupBatches(lots).map(lotIds => batchRequestSchema.parse({ version: 1, actorUserId, scope, operationKey: uuid(), action: "setup", command: { version: 1, lotIds } }));
}

export type BatchMoveInput = { quantity: number; destinationPlaceId: string; reason: string };
/** Builds the move from the row and places on screen. Throws when they do not allow it, so nothing is sent. */
export function createBatchMoveRequest(actorUserId: string, places: VenuePlacesWorkspace, row: AvailabilityRow, input: BatchMoveInput, operationKey: string): BatchRequest {
  if (places.actorUserId !== actorUserId || !places.permissions.placeSealed) throw new Error("batch_move_permission_required");
  if (row.conflicting) throw new Error("batch_move_stock_conflict");
  venuePlacePath(places.places, row.custodyLocationId); venuePlacePath(places.places, input.destinationPlaceId);
  // Tabs and line breaks come with pasted text; the record refuses them.
  const reason = input.reason.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return batchRequestSchema.parse({ version: 1, actorUserId, scope: places.scope, operationKey, action: "move", command: {
    version: 1, kind: "batch_move", packageId: row.packageId, sourcePlaceId: row.custodyLocationId, destinationPlaceId: input.destinationPlaceId,
    quantity: input.quantity, expectedSourceCount: row.preparedSealed, ...(reason ? { reason } : {}), confirmsBottlesPresent: true } });
}

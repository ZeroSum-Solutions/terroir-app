import type { BatchAction, BatchRequest } from "@/domains/custody/batch-move";
import { readKeptBatches } from "@/domains/custody/batch-move.recovery";
import type { CustodyScope } from "@/domains/custody/contract";
import { readPhysicalJournal } from "@/domains/custody/physical-recovery";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { VenuePlaceDraft } from "@/domains/custody/venue-place-recovery";
import type { LocatedBottle, StockLot, StockWorkspace } from "@/domains/custody/stock-read";
import { readVenuePlaceRecovery } from "@/domains/custody/venue-place-recovery";

/**
 * Batch and single stock commands wait for each other's answers, but only where they can meet: an unanswered move holds
 * the sealed bottles of its wine at its two places, an unanswered set-up its deliveries. Everything else carries on.
 * These look at what this device keeps, so a request from another tab counts too. A record that can't be read doesn't
 * hold up other work: the server checks every request against current stock, and the owner's screen says so.
 */
export const BATCH_WAITING = "A move or set-up of several bottles that includes this still has no answer. Press “Check again” under “Stock, places and past bottles” first.";

export const TAB_BUSY = "Another tab is sending something, so nothing was sent. Try again in a moment.";

const orNull = <T,>(read: () => T | null): T | null => { try { return read(); } catch { return null; } };
/** All of them, not only the one the screen offers first. */
const kept = (action: BatchAction, user: string, scope: CustodyScope) => orNull(() => readKeptBatches(action, user, scope)) ?? [];

type SealedPlace = { packageId: string; placeId: string };
/** A move sends the oldest bottles of a wine, so which ones it took isn't known before its answer. */
export function moveHolds(move: BatchRequest | null, { packageId, placeId }: SealedPlace): boolean {
  return move?.action === "move" && move.command.packageId === packageId && [move.command.sourcePlaceId, move.command.destinationPlaceId].includes(placeId);
}
export function bottleHeld(move: BatchRequest | null, row: LocatedBottle): boolean {
  return row.bottle.status === "sealed" && moveHolds(move, { packageId: row.identity.packageId, placeId: row.custodyLocationId });
}
/** Setting up a delivery where a move waits would change the number of bottles that move was checked against. */
export function lotHeld(move: BatchRequest | null, setup: BatchRequest | null, lot: StockLot): boolean {
  return setup?.action === "setup" && setup.command.lotIds.includes(lot.lotId) || moveHolds(move, { packageId: lot.identity.packageId, placeId: lot.custodyLocationId });
}
/** Whether an unanswered set-up and a move are about the same wine in the same place. A delivery that stock no longer names counts as yes. */
export function batchesMeet(setup: BatchRequest | null, move: BatchRequest | null, stock: StockWorkspace): boolean {
  if (setup?.action !== "setup" || move?.action !== "move") return false;
  return setup.command.lotIds.some(lotId => { const lot = stock.lots.find(item => item.lotId === lotId); return !lot || lotHeld(move, null, lot); });
}

/** For single entries, right before one is saved and sent. */
export function bottleWaits(user: string, scope: CustodyScope, row: LocatedBottle | undefined): boolean {
  return !!row && kept("move", user, scope).some(move => bottleHeld(move, row));
}
export function lotWaits(user: string, scope: CustodyScope, lot: StockLot | undefined): boolean {
  return !!lot && (kept("move", user, scope).some(move => lotHeld(move, null, lot)) || kept("setup", user, scope).some(setup => lotHeld(null, setup, lot)));
}
/** Moving one sealed bottle changes the number at both of its places. Naming a place changes no stock. */
export function placeMoveWaits(user: string, scope: CustodyScope, { mode, packageId, sourcePlaceId, destinationPlaceId }: VenuePlaceDraft): boolean {
  if (mode === "create" || !packageId) return false;
  const moves = kept("move", user, scope);
  return [sourcePlaceId, destinationPlaceId].some(placeId => !!placeId && moves.some(move => moveHolds(move, { packageId, placeId })));
}

/** A count that is starting or being recorded has no answer yet, or its answer hasn't reached the saved plan. */
export function countWaiting(user: string, scope: CustodyScope): boolean {
  return orNull(() => { const read = readPhysicalJournal(window.localStorage, user, scope, "count"); return read.ok && (read.journal?.status === "prepared" || read.journal?.status === "uncertain"); }) === true;
}
/**
 * The unanswered batch a count has to wait for before it starts or is recorded. A part that starts now could leave out
 * bottles being set up; a recorded one already names its deliveries. A move changes the numbers at both of its places.
 */
export function countHeldBy(request: PhysicalRequest, stock: StockWorkspace): BatchAction | null {
  const { actorUserId: user, scope } = request;
  if (request.action === "begin_count" && kept("setup", user, scope).length) return "setup";
  const sealed: { lotId: string; custodyLocationId?: string }[] = request.action === "count" ? request.command.sealedEntries
    : request.action !== "begin_count" ? [] : request.command.version === 2 ? request.command.lotLocations : request.command.lotIds.map(lotId => ({ lotId }));
  return kept("move", user, scope).some(move => sealed.some(({ lotId, custodyLocationId }) => {
    const lots = stock.lots.filter(lot => lot.lotId === lotId);
    return !lots.length || lots.some(lot => moveHolds(move, { packageId: lot.identity.packageId, placeId: custodyLocationId ?? lot.custodyLocationId }));
  })) ? "move" : null;
}
export const COUNT_HELD: Record<BatchAction, string> = {
  setup: "A set-up of deliveries has no answer yet, so nothing was sent. Check it again above first.",
  move: "A move of several of these bottles has no answer yet, so nothing was sent. Open Service and press “Check again” under “Stock, places and past bottles” first.",
};
export type OtherWork = "batch" | "service" | "count" | "places";
/**
 * Another request that has to be answered before this new batch is sent. `canCount` false: this person can't open or
 * settle a count here any more, so an unanswered one can't hold them up for good. It stays kept, and the server refuses
 * a count whose stock changed since it started.
 */
export function otherWorkWaiting(request: BatchRequest, stock: StockWorkspace, canCount = true): OtherWork | null {
  const { actorUserId: user, scope } = request;
  if (request.action === "move" ? kept("setup", user, scope).some(setup => batchesMeet(setup, request, stock)) : kept("move", user, scope).some(move => batchesMeet(request, move, stock))) return "batch";
  if (orNull(() => { const read = readPhysicalJournal(window.localStorage, user, scope, "service"); return read.ok && (read.journal?.status === "prepared" || read.journal?.status === "uncertain"); })) return "service";
  if (canCount && countWaiting(user, scope)) return "count";
  return orNull(() => readVenuePlaceRecovery(user, scope).journal?.status === "uncertain") ? "places" : null;
}

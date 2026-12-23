import { beforeEach, describe, expect, it } from "vitest";
import type { BatchRequest } from "@/domains/custody/batch-move";
import { batchKey, keepPendingBatch } from "@/domains/custody/batch-move.recovery";
import { moveRequest, setupRequest, stock, waitingLot } from "@/domains/custody/batch-move.test-helper";
import { physicalRequestSchema } from "@/domains/custody/physical-request";
import { id, scope, user } from "@/domains/custody/venue-place.fixtures.test-helper";
import { emptyVenuePlaceDraft } from "@/domains/custody/venue-place-recovery";
import { batchesMeet, bottleHeld, bottleWaits, countHeldBy, lotHeld, lotWaits, otherWorkWaiting, placeMoveWaits } from "./other-work";

const data = stock(), row = data.bottles[0], lot = waitingLot(id(25), 4);
const packed = { ...lot, identity: { ...lot.identity, packageId: id(24) } };
const drafted = { ...emptyVenuePlaceDraft(), mode: "move" as const, packageId: id(23), sourcePlaceId: id(14), destinationPlaceId: id(12) };
/** Recording a count of one delivery at one place. */
const record = (lotId: string, custodyLocationId: string) => physicalRequestSchema.parse({ version: 1, actorUserId: user, scope, operationKey: id(70), action: "count", command: { version: 2, kind: "physical_count", ...scope, operationKey: id(70), sessionId: id(71), entries: [],
  sealedEntries: [{ lotId, custodyLocationId, expectedPostingVersion: 1, expectedPackages: 3, targetPackages: 3, note: null }] } });
beforeEach(() => localStorage.clear());

describe("what an unanswered batch holds up", () => {
  it("is only the sealed bottles of the moved wine at its two places", () => {
    expect(bottleHeld(moveRequest, row)).toBe(true); expect(bottleHeld(moveRequest, { ...row, custodyLocationId: id(13) })).toBe(true);
    expect(bottleHeld(moveRequest, { ...row, custodyLocationId: id(14) })).toBe(false); expect(bottleHeld(moveRequest, { ...row, bottle: { ...row.bottle, status: "open" } })).toBe(false);
    expect(bottleHeld(moveRequest, { ...row, identity: { ...row.identity, packageId: id(24) } })).toBe(false); expect(bottleHeld(null, row)).toBe(false);
  });
  it("is only the deliveries being set up, or the moved wine’s own", () => {
    expect(lotHeld(null, setupRequest, lot)).toBe(true); expect(lotHeld(null, setupRequest, waitingLot(id(27), 4))).toBe(false);
    expect(lotHeld(moveRequest, null, lot)).toBe(true); expect(lotHeld(moveRequest, null, packed)).toBe(false);
  });
  it("counts a delivery stock no longer names as meeting the move", () => {
    const only = { ...setupRequest, command: { version: 1, lotIds: [lot.lotId] } } as BatchRequest;
    expect(batchesMeet(only, moveRequest, stock([lot]))).toBe(true); expect(batchesMeet(only, moveRequest, stock([packed]))).toBe(false); expect(batchesMeet(only, moveRequest, stock([]))).toBe(true);
  });
  it("reads what this device keeps, and naming a place never waits", () => {
    const draft = drafted;
    expect([bottleWaits(user, scope, row), lotWaits(user, scope, lot), placeMoveWaits(user, scope, draft)]).toEqual([false, false, false]);
    keepPendingBatch(moveRequest);
    expect([bottleWaits(user, scope, row), lotWaits(user, scope, lot), placeMoveWaits(user, scope, draft)]).toEqual([true, true, true]);
    expect(placeMoveWaits(user, scope, { ...draft, mode: "create" })).toBe(false); expect(bottleWaits(id(99), scope, row)).toBe(false);
    expect(otherWorkWaiting(setupRequest, data)).toBe("batch");
  });
  it("looks at every request that is kept, not only the oldest", () => {
    const elsewhere = { ...moveRequest, operationKey: id(62), command: { ...moveRequest.command, packageId: id(24) } } as BatchRequest, far = { ...setupRequest, command: { version: 1, lotIds: [id(28)] } } as BatchRequest;
    localStorage.setItem(batchKey("move", user, scope), JSON.stringify(elsewhere)); localStorage.setItem(batchKey("setup", user, scope), JSON.stringify(far));
    expect([bottleWaits(user, scope, row), lotWaits(user, scope, lot), placeMoveWaits(user, scope, drafted)]).toEqual([false, false, false]); expect(otherWorkWaiting(setupRequest, stock([lot, waitingLot(id(26), 4)]))).toBeNull();
    for (const request of [moveRequest, setupRequest]) localStorage.setItem(`${batchKey(request.action, user, scope)}:${request.operationKey}`, JSON.stringify({ savedAt: 1, request }));
    expect([bottleWaits(user, scope, row), lotWaits(user, scope, lot), placeMoveWaits(user, scope, drafted)]).toEqual([true, true, true]);
    expect(otherWorkWaiting(setupRequest, stock([lot, waitingLot(id(26), 4)]))).toBe("batch"); expect(countHeldBy(record(id(21), id(12)), data)).toBe("move");
  });
  it("holds a count’s record back only for a move of the same bottles", () => {
    expect(countHeldBy(record(id(21), id(12)), data)).toBeNull(); keepPendingBatch(setupRequest); expect(countHeldBy(record(id(21), id(12)), data)).toBeNull();
    keepPendingBatch(moveRequest);
    expect(countHeldBy(record(id(21), id(12)), data)).toBe("move"); expect(countHeldBy(record(id(21), id(13)), data)).toBe("move"); expect(countHeldBy(record(id(99), id(12)), data)).toBe("move");
    expect(countHeldBy(record(id(21), id(14)), data)).toBeNull();
  });
  it("holds nothing up for an entry that can’t be read", () => {
    localStorage.setItem(`${batchKey("move", user, scope)}:${moveRequest.operationKey}`, "{half");
    expect(bottleWaits(user, scope, row)).toBe(false); expect(otherWorkWaiting(setupRequest, data)).toBeNull();
  });
});

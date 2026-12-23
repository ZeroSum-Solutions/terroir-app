import { describe, expect, it } from "vitest";
import { summarizeAvailability } from "./availability";
import { batchRequestSchema, createBatchMoveRequest, createSetupRequests, lotsToSetUp, matchBatchReceipt, SETUP_LOTS_MAX } from "./batch-move";
import { batchReceipt, moveRequest, setupRequest, stock, waitingLot } from "./batch-move.test-helper";
import { batchKey, keepPendingBatch, readPendingBatch, settlePendingBatch } from "./batch-move.recovery";
import { TestStorage } from "./fixtures.test-helper";
import { id, scope, user, workspace } from "./venue-place.fixtures.test-helper";

const change = (request: typeof moveRequest, command: object) => batchRequestSchema.safeParse({ ...request, command: { ...request.command, ...command } }).success;
const row = () => summarizeAvailability(stock()).find((item) => item.custodyLocationId === id(12))!;
let next = 500;
const uuid = () => id(next++);

describe("batch commands", () => {
  it("defaults the reason and refuses what the record refuses", () => {
    expect(moveRequest.command).toMatchObject({ reason: "Put away" });
    for (const command of [{ quantity: 0 }, { quantity: 101, expectedSourceCount: 200 }, { quantity: 4 }, { quantity: 1.5 }, { destinationPlaceId: id(12) },
      { confirmsBottlesPresent: false }, { reason: "" }, { reason: "two\nlines" }, { extra: 1 }]) expect(change(moveRequest, command), JSON.stringify(command)).toBe(false);
    for (const lotIds of [[], [id(26), id(25)], [id(25), id(25)], Array.from({ length: SETUP_LOTS_MAX + 1 }, (_, index) => id(1000 + index))]) expect(change(setupRequest, { lotIds })).toBe(false);
  });
  it("accepts only the receipt of exactly this request", () => {
    for (const request of [moveRequest, setupRequest]) {
      const receipt = batchReceipt(request);
      expect(matchBatchReceipt(request, receipt)).toEqual(receipt);
      expect(matchBatchReceipt(request, { ...receipt, replayed: true })).not.toBeNull();
      expect(matchBatchReceipt(request, { ...receipt, operationKey: id(99) })).toBeNull();
      expect(matchBatchReceipt(request, { ...receipt, venueId: id(99) })).toBeNull();
      expect(matchBatchReceipt(request, batchReceipt(request === moveRequest ? setupRequest : moveRequest))).toBeNull();
    }
    const moved = batchReceipt(moveRequest), made = batchReceipt(setupRequest);
    if (moved.kind !== "venue_sealed_batch_move" || made.kind !== "physical_materialize_batch") throw new Error("kind");
    expect(matchBatchReceipt(moveRequest, { ...moved, moved: moved.moved.slice(1) })).toBeNull();
    expect(matchBatchReceipt(moveRequest, { ...moved, moved: [moved.moved[0], { ...moved.moved[1], bottleId: moved.moved[0].bottleId }] })).toBeNull();
    expect(matchBatchReceipt(setupRequest, { ...made, createdBottles: 7 })).toBeNull();
    expect(matchBatchReceipt(setupRequest, { ...made, lots: [...made.lots].reverse() })).toBeNull();
  });
  it("lists only deliveries that are not set up and splits them at 50 deliveries and 1000 bottles", () => {
    expect(lotsToSetUp(stock([waitingLot(id(25), 4), waitingLot(id(26), 1001), { ...waitingLot(id(27), 4), materializedCount: 4 }])).map((lot) => lot.lotId)).toEqual([id(25)]);
    const sizes = (counts: number[]) => createSetupRequests(user, scope, counts.map((count, index) => waitingLot(id(1000 + index), count)).reverse(), uuid)
      .map((request) => request.action === "setup" ? request.command.lotIds.length : 0);
    expect(sizes(Array.from({ length: 51 }, () => 1))).toEqual([50, 1]);
    expect(sizes([600, 400, 1])).toEqual([2, 1]);
    expect(sizes([])).toEqual([]);
  });
  it("builds a move from the row on screen, with its count of set-up bottles", () => {
    const input = { quantity: 2, destinationPlaceId: id(13), reason: " \tBar\nrestock " };
    expect(createBatchMoveRequest(user, workspace, row(), input, id(60)).command).toEqual({ ...moveRequest.command, reason: "Bar restock" });
    expect(createBatchMoveRequest(user, workspace, row(), { ...input, reason: " " }, id(60))).toEqual(moveRequest);
    expect(() => createBatchMoveRequest(user, workspace, row(), { ...input, quantity: 4 }, id(60))).toThrow();
    expect(() => createBatchMoveRequest(user, workspace, row(), { ...input, destinationPlaceId: id(99) }, id(60))).toThrow();
    expect(() => createBatchMoveRequest(user, { ...workspace, permissions: { ...workspace.permissions, placeSealed: false } }, row(), input, id(60))).toThrow("batch_move_permission_required");
  });
});

describe("the unanswered batch kept on this device", () => {
  it("keeps one request until it is settled and never replaces another", () => {
    const storage = new TestStorage(), other = { ...moveRequest, operationKey: id(62) };
    keepPendingBatch(moveRequest, storage); keepPendingBatch(moveRequest, storage);
    expect(readPendingBatch("move", user, scope, storage)).toEqual(moveRequest);
    expect(readPendingBatch("setup", user, scope, storage)).toBeNull();
    expect(readPendingBatch("move", user, { ...scope, venueId: id(99) }, storage)).toBeNull();
    expect(() => keepPendingBatch(other, storage)).toThrow("batch_already_pending");
    settlePendingBatch(other, storage);
    expect(readPendingBatch("move", user, scope, storage)).toEqual(moveRequest);
    settlePendingBatch(moveRequest, storage);
    expect(storage.length).toBe(0);
  });
  it("refuses when storage fails, drops a write or holds something else", () => {
    const storage = new TestStorage();
    storage.writeMode = "drop"; expect(() => keepPendingBatch(moveRequest, storage)).toThrow("batch_storage_refused");
    storage.writeMode = "throw"; expect(() => keepPendingBatch(moveRequest, storage)).toThrow();
    expect(() => keepPendingBatch(moveRequest, null)).toThrow("batch_storage_unavailable");
    storage.values.set(batchKey("move", user, scope), "{}"); expect(() => readPendingBatch("move", user, scope, storage)).toThrow();
    storage.values.set(batchKey("move", user, scope), JSON.stringify({ ...moveRequest, actorUserId: id(99) }));
    expect(() => readPendingBatch("move", user, scope, storage)).toThrow("batch_storage_mismatch");
    storage.removeFails = true; expect(() => settlePendingBatch(moveRequest, storage)).not.toThrow();
  });
});

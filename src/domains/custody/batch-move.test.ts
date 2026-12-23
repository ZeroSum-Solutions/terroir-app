import { describe, expect, it, vi } from "vitest";
import { summarizeAvailability } from "./availability";
import { batchRequestSchema, createBatchMoveRequest, createSetupRequests, lotsToSetUp, matchBatchReceipt, olderNotSetUp, SETUP_LOTS_MAX, unconfirmedLots } from "./batch-move";
import { batchReceipt, moveRequest, setupRequest, stock, waitingLot } from "./batch-move.test-helper";
import { batchKey, clearBatchRecord, isBatchKept, keepPendingBatch, markBatchRepeated, readBatchRecord, readPendingBatch, settlePendingBatch, settleRefusedBatch } from "./batch-move.recovery";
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
    const split = createSetupRequests(user, scope, Array.from({ length: 101 }, (_, index) => waitingLot(id(1000 + index), 1)), uuid);
    expect(split).toHaveLength(3); expect(new Set(split.map((request) => request.operationKey)).size).toBe(3);
  });
  it("leaves an unanswered set-up out of what is not set up, and says which older deliveries are not", () => {
    const data = stock([waitingLot(id(25), 4), waitingLot(id(26), 4), waitingLot(id(27), 4)]);
    expect(lotsToSetUp(data, setupRequest).map((lot) => lot.lotId)).toEqual([id(27)]);
    expect(unconfirmedLots(data, setupRequest).map((lot) => lot.lotId)).toEqual([id(25), id(26)]);
    expect(unconfirmedLots(data, moveRequest)).toEqual([]); expect(unconfirmedLots(data, null)).toEqual([]);
    const at = (known: string | undefined, waiting: string | undefined) => { const now = stock([{ ...waitingLot(id(25), 4), receivedAt: waiting }]); now.lots[0].receivedAt = known; return olderNotSetUp(now, id(23), id(12)); };
    expect(at("2026-12-08T10:00:00Z", "2026-12-07T10:00:00Z")).toBe("older"); expect(at("2026-12-07T10:00:00Z", "2026-12-08T10:00:00Z")).toBe("none");
    expect(at("2026-12-07T10:00:00Z", undefined)).toBe("unknown"); expect(olderNotSetUp(stock([]), id(23), id(12))).toBe("none");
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
    keepPendingBatch(moveRequest, storage); expect(() => keepPendingBatch(moveRequest, storage)).toThrow("batch_already_pending");
    expect(readPendingBatch("move", user, scope, storage)).toEqual(moveRequest);
    expect(readPendingBatch("setup", user, scope, storage)).toBeNull();
    expect(readPendingBatch("move", user, { ...scope, venueId: id(99) }, storage)).toBeNull();
    expect(() => keepPendingBatch(other, storage)).toThrow("batch_already_pending");
    settlePendingBatch(other, storage);
    expect(readPendingBatch("move", user, scope, storage)).toEqual(moveRequest);
    settlePendingBatch(moveRequest, storage);
    expect(storage.length).toBe(0);
  });
  it("sends again only what is still kept, and never puts back what another tab settled", () => {
    const storage = new TestStorage();
    keepPendingBatch(moveRequest, storage); expect(isBatchKept(moveRequest, storage)).toBe(true);
    expect(isBatchKept({ ...moveRequest, command: { ...moveRequest.command, quantity: 1 } } as typeof moveRequest, storage)).toBe(false);
    settlePendingBatch(moveRequest, storage);
    expect(isBatchKept(moveRequest, storage)).toBe(false); expect(storage.length).toBe(0);
  });
  it("offers the oldest request first, starting with one kept under the earlier single key", () => {
    const storage = new TestStorage(), [first, second, third] = [id(63), id(62), id(61)].map((operationKey) => ({ ...moveRequest, operationKey }));
    const clock = vi.spyOn(Date, "now").mockReturnValueOnce(1).mockReturnValueOnce(2);
    keepPendingBatch(first, storage); const [firstEntry] = [...storage.values]; storage.clear();
    keepPendingBatch(second, storage); clock.mockRestore();
    storage.values.set(...firstEntry); storage.values.set(batchKey("move", user, scope), JSON.stringify(third));
    expect(() => keepPendingBatch(moveRequest, storage)).toThrow("batch_already_pending");
    for (const request of [first, second, third]) expect(isBatchKept(request, storage)).toBe(true);
    for (const request of [third, first, second]) { expect(readPendingBatch("move", user, scope, storage)).toEqual(request); settlePendingBatch(request, storage); }
    expect(storage.length).toBe(0);
  });
  it("lets a refusal settle a request only while nobody sent it again", () => {
    const storage = new TestStorage(); keepPendingBatch(moveRequest, storage);
    expect(settleRefusedBatch(moveRequest, false, storage)).toBe("settled"); expect(settleRefusedBatch(moveRequest, false, storage)).toBe("gone"); expect(markBatchRepeated(moveRequest, storage)).toBe(false);
    keepPendingBatch(moveRequest, storage); const { entries } = readBatchRecord("move", user, scope, storage);
    expect(markBatchRepeated(moveRequest, storage)).toBe(true); const once = readBatchRecord("move", user, scope, storage); expect(markBatchRepeated(moveRequest, storage)).toBe(true);
    expect(settleRefusedBatch(moveRequest, false, storage)).toBe("kept"); expect(readPendingBatch("move", user, scope, storage)).toEqual(moveRequest);
    for (const shown of [entries, once.entries]) expect(clearBatchRecord(shown, storage)).toBe("changed"); // Every send makes what a person looked at out of date.
    expect(settleRefusedBatch(moveRequest, true, storage)).toBe("settled"); expect(storage.length).toBe(0);
  });
  it("notes a repeat of a request kept under the earlier single key too, and keeps its place in the row", () => {
    const storage = new TestStorage(), old = batchKey("move", user, scope); storage.values.set(old, JSON.stringify(moveRequest));
    storage.values.set(`${old}:${id(62)}`, JSON.stringify({ savedAt: 5, request: { ...moveRequest, operationKey: id(62) } }));
    expect(markBatchRepeated(moveRequest, storage)).toBe(true); expect(storage.values.has(old)).toBe(false); expect(readPendingBatch("move", user, scope, storage)).toEqual(moveRequest);
    expect(settleRefusedBatch(moveRequest, false, storage)).toBe("kept");
    storage.writeMode = "drop"; expect(markBatchRepeated(moveRequest, storage)).toBe(false);
  });
  it("refuses when storage fails or drops a write", () => {
    const storage = new TestStorage();
    storage.writeMode = "drop"; expect(() => keepPendingBatch(moveRequest, storage)).toThrow("batch_storage_refused");
    storage.writeMode = "throw"; expect(() => keepPendingBatch(moveRequest, storage)).toThrow();
    expect(() => keepPendingBatch(moveRequest, null)).toThrow("batch_storage_unavailable");
    expect(() => readBatchRecord("move", user, scope, null)).toThrow("batch_storage_unavailable");
  });
  it("still offers a request whose entry couldn’t be removed after its answer", () => {
    const storage = new TestStorage(); keepPendingBatch(moveRequest, storage);
    storage.removeFails = true; expect(() => settlePendingBatch(moveRequest, storage)).not.toThrow();
    expect(readPendingBatch("move", user, scope, storage)).toEqual(moveRequest); expect(clearBatchRecord(readBatchRecord("move", user, scope, storage).entries, storage)).toBe("failed");
  });
  it("ignores another person’s entry under this key, and never removes it", () => {
    const storage = new TestStorage(), key = batchKey("move", user, scope), theirs = JSON.stringify({ ...moveRequest, actorUserId: id(99) });
    storage.values.set(key, theirs);
    storage.values.set(`${key}:${id(77)}`, JSON.stringify({ savedAt: 1, request: { ...moveRequest, operationKey: id(77), scope: { ...scope, venueId: id(98) } } }));
    expect(readBatchRecord("move", user, scope, storage)).toEqual({ pending: null, entries: [], unreadable: [] });
    keepPendingBatch(moveRequest, storage); expect(readPendingBatch("move", user, scope, storage)).toEqual(moveRequest);
    settlePendingBatch(moveRequest, storage); clearBatchRecord([], storage);
    expect(storage.values.get(key)).toBe(theirs); expect(storage.length).toBe(2);
  });
  it("reports what it can’t read, holds back only its own kind, and clears exactly what was shown", () => {
    const storage = new TestStorage(), key = `${batchKey("move", user, scope)}:${id(77)}`;
    storage.values.set(key, "{half");
    const { unreadable } = readBatchRecord("move", user, scope, storage);
    expect(unreadable).toEqual([{ key, raw: "{half" }]);
    expect(() => keepPendingBatch(moveRequest, storage)).toThrow("batch_storage_unreadable"); keepPendingBatch(setupRequest, storage);
    storage.values.set(key, "{other"); expect(clearBatchRecord(unreadable, storage)).toBe("changed"); expect(storage.values.get(key)).toBe("{other");
    expect(clearBatchRecord(readBatchRecord("move", user, scope, storage).unreadable, storage)).toBe("cleared"); expect(clearBatchRecord(unreadable, storage)).toBe("gone");
    expect(storage.values.has(key)).toBe(false); expect(readPendingBatch("setup", user, scope, storage)).toEqual(setupRequest);
  });
});

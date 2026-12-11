import { describe, expect, it } from "vitest";

import { canonicalCountPayload, createCountCommand, matchCountReceipt, previewCountCommand } from "./count-command";
import { bottle, id, scope, secondBottle } from "./fixtures.test-helper";

export const requestedCounts = [
  { bottleId: secondBottle.bottleId, expectedVersion: 3, targetRemainingMl: 220, note: null },
  { bottleId: bottle.bottleId, expectedVersion: 3, targetRemainingMl: 390, note: "Measured" },
];
export const countCommand = () => createCountCommand(id(30), scope, requestedCounts, [bottle, secondBottle]);
export const countReceipt = () => ({
  version: 1, kind: "physical_count", ...scope, operationKey: id(30),
  canonicalPayload: canonicalCountPayload(countCommand()), replayed: false,
  entries: [
    { entryOrdinal: 0, eventId: id(31), postState: { ...bottle, remainingMl: 390, stateVersion: 4 } },
    { entryOrdinal: 1, eventId: id(32), postState: { ...secondBottle, remainingMl: 220, stateVersion: 4 } },
  ],
});

describe("atomic physical count contracts", () => {
  it("normalizes and orders identities independently of input order", () => {
    const other = createCountCommand(id(30).toUpperCase(), scope, [...requestedCounts].reverse(), [secondBottle, bottle]);
    expect(canonicalCountPayload(other)).toBe(canonicalCountPayload(countCommand()));
    expect(countCommand().entries.map((entry) => entry.bottleId)).toEqual([bottle.bottleId, secondBottle.bottleId]);
  });

  it("rejects a stale final entry without mutating or returning any partial stock", () => {
    const snapshots = structuredClone([bottle, { ...secondBottle, stateVersion: 4 }]);
    expect(() => previewCountCommand(countCommand(), snapshots, scope)).toThrow("stale_bottle_state");
    expect(snapshots).toEqual([bottle, { ...secondBottle, stateVersion: 4 }]);
  });

  it("predicts one version step for each exact bottle without applying it", () => {
    expect(previewCountCommand(countCommand(), [bottle, secondBottle], scope)).toEqual([
      { ...bottle, remainingMl: 390, stateVersion: 4 }, { ...secondBottle, remainingMl: 220, stateVersion: 4 },
    ]);
    expect(bottle.remainingMl).toBe(400);
  });

  it.each([[], Array.from({ length: 101 }, () => requestedCounts[0]), [requestedCounts[0], requestedCounts[0]]])
    ("rejects empty, excessive or duplicate batches", (entries) => {
      expect(() => createCountCommand(id(30), scope, entries, [bottle, secondBottle])).toThrow();
    });

  it.each([-1, 0.1, 751, 2_147_483_648, Number.MAX_SAFE_INTEGER])("rejects invalid measured volume %s", (targetRemainingMl) => {
    expect(() => createCountCommand(id(30), scope, [{ ...requestedCounts[0], targetRemainingMl }], [secondBottle])).toThrow();
  });

  it("requires explicit version and note, open state and exact venue", () => {
    expect(() => createCountCommand(id(30), scope, [{ bottleId: bottle.bottleId, targetRemainingMl: 1 }], [bottle])).toThrow();
    expect(() => createCountCommand(id(30), scope, [requestedCounts[1]], [{ ...bottle, status: "sealed", remainingMl: 750 }])).toThrow();
    expect(() => createCountCommand(id(30), scope, [requestedCounts[1]], [{ ...bottle, venueId: id(99) }])).toThrow("scope_mismatch");
    expect(() => previewCountCommand(countCommand(), [bottle, secondBottle], { ...scope, actorId: id(99) })).toThrow("scope_mismatch");
  });

  it("accepts a complete receipt and rejects partial/reordered/duplicate-event receipts", () => {
    expect(matchCountReceipt(countCommand(), countReceipt())).toBe(true);
    expect(matchCountReceipt(countCommand(), { ...countReceipt(), entries: countReceipt().entries.slice(0, 1) })).toBe(false);
    expect(matchCountReceipt(countCommand(), { ...countReceipt(), entries: [...countReceipt().entries].reverse() })).toBe(false);
    expect(matchCountReceipt(countCommand(), { ...countReceipt(), entries: countReceipt().entries.map((entry) => ({ ...entry, eventId: id(31) })) })).toBe(false);
  });

  it("rejects capacity, identity, scope, state and measured-result substitution", () => {
    const receipt = countReceipt();
    for (const alteration of [{ remainingMl: 391 }, { capturedCapacityMl: 751 }, { lotId: id(99) },
      { wineId: id(99) }, { tenantId: id(99) }, { stateVersion: 5 }]) {
      expect(matchCountReceipt(countCommand(), { ...receipt, entries: [
        { ...receipt.entries[0], postState: { ...receipt.entries[0].postState, ...alteration } }, receipt.entries[1],
      ] })).toBe(false);
    }
    expect(matchCountReceipt(countCommand(), { ...receipt, actorId: id(99) })).toBe(false);
    expect(matchCountReceipt(countCommand(), { ...receipt, canonicalPayload: "{}" })).toBe(false);
  });
});

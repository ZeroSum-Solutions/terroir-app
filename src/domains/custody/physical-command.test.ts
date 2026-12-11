import { describe, expect, it } from "vitest";

import { bottle, id, scope, secondBottle } from "./fixtures.test-helper";
import {
  canonicalServicePayload, createServiceCommand, matchServiceReceipt,
  parsePhysicalBottle, previewServiceCommand, selectPhysicalBottle,
} from "./physical-command";

const pour = () => createServiceCommand(bottle, scope, { operationKey: id(20), kind: "pour", amountMl: 125 });
const receipt = () => {
  const command = pour();
  return { version: 1, kind: "physical_service", ...scope, operationKey: command.operationKey,
    canonicalPayload: canonicalServicePayload(command), eventId: id(21), replayed: false,
    postState: { ...bottle, remainingMl: 275, stateVersion: 4 } };
};

describe("exact physical service contracts", () => {
  it("selects the requested one of two same-wine bottles and changes no snapshot", () => {
    const rows = structuredClone([bottle, secondBottle]);
    const selected = selectPhysicalBottle(rows, secondBottle.bottleId);
    const command = createServiceCommand(selected, scope, { operationKey: id(20), kind: "pour", amountMl: 125 });
    expect(previewServiceCommand(command, selected, scope).remainingMl).toBe(75);
    expect(rows).toEqual([bottle, secondBottle]);
    expect(command.bottleId).toBe(secondBottle.bottleId);
  });

  it.each([undefined, null, "", id(99)])("does not select an implicit or absent bottle: %s", (selection) => {
    expect(() => selectPhysicalBottle([bottle, secondBottle], selection)).toThrow();
  });

  it("rejects duplicate identity even if a matching row could be selected first", () => {
    expect(() => selectPhysicalBottle([bottle, { ...bottle, remainingMl: 1 }], bottle.bottleId)).toThrow("duplicate_bottle_identity");
  });

  it.each([0, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER, 2_147_483_648])("rejects invalid integer volume %s", (amountMl) => {
    expect(() => createServiceCommand(bottle, scope, { operationKey: id(20), kind: "pour", amountMl })).toThrow();
  });

  it("never spills, splits or substitutes when one bottle has insufficient volume", () => {
    expect(() => createServiceCommand(secondBottle, scope, { operationKey: id(20), kind: "pour", amountMl: 201 }))
      .toThrow("insufficient_bottle_volume");
    expect(() => createServiceCommand(bottle, scope, { operationKey: id(20), kind: "pour", amountMl: 1, autoSpill: true })).toThrow();
  });

  it.each(["actorId", "tenantId", "venueId"] as const)("rejects a command in another %s", (field) => {
    expect(() => previewServiceCommand(pour(), bottle, { ...scope, [field]: id(99) })).toThrow("scope_mismatch");
  });

  it.each(["lotId", "wineId", "capturedCapacityMl", "stateVersion", "remainingMl"] as const)("rejects changed immutable/prestate %s", (field) => {
    const changed = { ...bottle, [field]: typeof bottle[field] === "number" ? Number(bottle[field]) + 1 : id(99) };
    expect(() => previewServiceCommand(pour(), changed, scope)).toThrow();
  });

  it("refuses exhausted version arithmetic", () => {
    expect(() => createServiceCommand({ ...bottle, stateVersion: Number.MAX_SAFE_INTEGER }, scope,
      { operationKey: id(20), kind: "pour", amountMl: 1 })).toThrow();
    expect(() => parsePhysicalBottle({ ...bottle, stateVersion: Number.MAX_SAFE_INTEGER + 1 })).toThrow();
  });

  it("requires explicit waste before closing a bottle containing wine", () => {
    expect(() => createServiceCommand(bottle, scope, { operationKey: id(20), kind: "close" })).toThrow("explicit_waste_required");
    const waste = createServiceCommand(bottle, scope, { operationKey: id(20), kind: "waste", amountMl: 400, reason: "Spoiled" });
    const emptied = previewServiceCommand(waste, bottle, scope);
    const close = createServiceCommand(emptied, scope, { operationKey: id(22), kind: "close" });
    expect(previewServiceCommand(close, emptied, scope).status).toBe("closed");
  });

  it("opens the selected sealed unit while retaining its captured identity/capacity", () => {
    const sealed = { ...bottle, status: "sealed", remainingMl: 750 };
    const command = createServiceCommand(sealed, scope, { operationKey: id(20), kind: "open", preservationMethod: "argon" });
    expect(previewServiceCommand(command, sealed, scope)).toEqual({ ...sealed, status: "open", stateVersion: 4 });
  });

  it("requires same-bottle confirmation and a different operation for reversal", () => {
    const input = { operationKey: id(20), kind: "undo", reversalOfOperationKey: id(22), restoreMl: 125, confirmsSameBottlePresent: true };
    expect(previewServiceCommand(createServiceCommand(bottle, scope, input), bottle, scope).remainingMl).toBe(525);
    expect(() => createServiceCommand(bottle, scope, { ...input, confirmsSameBottlePresent: false })).toThrow();
    expect(() => createServiceCommand(bottle, scope, { ...input, reversalOfOperationKey: id(20) })).toThrow("invalid_reversal");
    expect(() => createServiceCommand(bottle, scope, { ...input, restoreMl: 351 })).toThrow("invalid_reversal");
  });

  it("accepts only an exact matching committed/replayed receipt", () => {
    expect(matchServiceReceipt(pour(), receipt())).toBe(true);
    expect(matchServiceReceipt(pour(), { ...receipt(), replayed: true })).toBe(true);
  });

  it.each(["actorId", "tenantId", "venueId", "operationKey"] as const)("rejects another receipt %s", (field) => {
    expect(matchServiceReceipt(pour(), { ...receipt(), [field]: id(99) })).toBe(false);
  });

  it("rejects malformed, wrong-volume, changed-lot, partial and hidden-field receipts", () => {
    for (const wrong of [null, {}, { ...receipt(), canonicalPayload: "different" },
      { ...receipt(), postState: { ...receipt().postState, remainingMl: 274 } },
      { ...receipt(), postState: { ...receipt().postState, lotId: id(99) } },
      { ...receipt(), postState: { ...receipt().postState, stateVersion: 5 } },
      { ...receipt(), privateActors: [] }, { ...receipt(), eventId: "not-an-id" }]) {
      expect(matchServiceReceipt(pour(), wrong)).toBe(false);
    }
  });
});

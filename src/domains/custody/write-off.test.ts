import { describe, expect, it } from "vitest";
import { bottle, id, scope } from "./fixtures.test-helper";
import { commandPayload, matchesPhysicalReceipt, physicalRequestSchema } from "./physical-request";
import {
  canonicalDisposalPayload, canonicalPourCompPayload, createDisposalCommand, createPourCompCommand, disposalCommandSchema,
  matchDisposalReceipt, matchPourCompReceipt, previewDisposalCommand, WRITE_OFF_REASONS, type CompablePour, type DisposalCommand,
} from "./write-off";

const key = id(80);
const sealed = { ...bottle, status: "sealed" as const, remainingMl: 750, stateVersion: 0 };
const closed = { ...bottle, status: "closed" as const, remainingMl: 0, stateVersion: 4 };
const broken = { operationKey: key, kind: "write_off", reason: "broken", note: null } as const;
const undo = { operationKey: key, kind: "undo", reversalOfOperationKey: id(81), restoreMl: 400, restoreStatus: "open", confirmsSameBottlePresent: true } as const;
const pour: CompablePour = { eventId: id(100), bottleId: bottle.bottleId, kind: "pour", before: { ...bottle, remainingMl: 550, stateVersion: 2 }, after: bottle };
const receiptFor = (command: DisposalCommand, before: typeof bottle, replayed = false) => ({ version: 1, kind: "bottle_disposal", ...scope,
  operationKey: command.operationKey, canonicalPayload: canonicalDisposalPayload(command), eventId: id(90),
  postState: previewDisposalCommand(command, before, scope), replayed });

describe("write-off, whole-bottle sale and undo commands", () => {
  it.each([["sealed", sealed], ["open", bottle]] as const)("writes off a %s bottle to closed at 0 ml", (_, before) => {
    const command = createDisposalCommand(before, scope, broken);
    expect(command).toMatchObject({ expectedVersion: before.stateVersion, expectedRemainingMl: before.remainingMl, expectedStatus: before.status, reason: "broken", note: null });
    expect(previewDisposalCommand(command, before, scope)).toEqual({ ...before, status: "closed", remainingMl: 0, stateVersion: before.stateVersion + 1 });
  });
  it("takes each reason, needs a note for other, and trims the note", () => {
    for (const reason of WRITE_OFF_REASONS.filter((value) => value !== "other")) expect(() => createDisposalCommand(bottle, scope, { ...broken, reason })).not.toThrow();
    for (const note of [null, "", "   ", "x".repeat(501)]) expect(() => createDisposalCommand(bottle, scope, { ...broken, reason: "other", note })).toThrow();
    expect(createDisposalCommand(bottle, scope, { ...broken, reason: "other", note: "  cork crumbled " })).toMatchObject({ note: "cork crumbled" });
    expect(() => createDisposalCommand(bottle, scope, { ...broken, reason: "stolen" })).toThrow();
    expect(() => createDisposalCommand(bottle, scope, { operationKey: key, kind: "write_off", reason: "broken" })).toThrow();
  });
  it("refuses closed and empty bottles, and sells only a sealed one", () => {
    expect(() => createDisposalCommand(closed, scope, broken)).toThrow("nothing_to_write_off");
    expect(() => createDisposalCommand({ ...bottle, remainingMl: 0 }, scope, broken)).toThrow("nothing_to_write_off");
    const sale = { operationKey: key, kind: "sell_bottle" };
    expect(previewDisposalCommand(createDisposalCommand(sealed, scope, sale), sealed, scope)).toMatchObject({ status: "closed", remainingMl: 0, stateVersion: 1 });
    expect(() => createDisposalCommand(bottle, scope, sale)).toThrow("bottle_not_sealed");
  });
  it("refuses another scope and a changed bottle", () => {
    const command = createDisposalCommand(bottle, scope, broken);
    expect(() => previewDisposalCommand(command, bottle, { ...scope, venueId: id(99) })).toThrow();
    expect(() => previewDisposalCommand(command, { ...bottle, stateVersion: 4 }, scope)).toThrow();
  });
  it("undoes only a closed bottle, with the same-bottle confirmation and a possible amount", () => {
    expect(previewDisposalCommand(createDisposalCommand(closed, scope, undo), closed, scope)).toEqual({ ...closed, status: "open", remainingMl: 400, stateVersion: 5 });
    expect(previewDisposalCommand(createDisposalCommand(closed, scope, { ...undo, restoreStatus: "sealed", restoreMl: 750 }), closed, scope)).toMatchObject({ status: "sealed", remainingMl: 750 });
    expect(() => createDisposalCommand(bottle, scope, undo)).toThrow("bottle_not_closed");
    for (const change of [{ restoreStatus: "sealed" }, { restoreMl: 751 }, { reversalOfOperationKey: key }]) {
      expect(() => createDisposalCommand(closed, scope, { ...undo, ...change })).toThrow("invalid_reversal");
    }
    for (const change of [{ confirmsSameBottlePresent: false }, { restoreMl: 0 }, { restoreStatus: "closed" }]) {
      expect(() => createDisposalCommand(closed, scope, { ...undo, ...change })).toThrow();
    }
  });
  it("binds a receipt to its command, scope and result", () => {
    for (const [command, before] of [[createDisposalCommand(sealed, scope, broken), sealed], [createDisposalCommand(closed, scope, undo), closed]] as const) {
      const receipt = receiptFor(command, before);
      expect(matchDisposalReceipt(command, receipt)).toBe(true);
      expect(matchDisposalReceipt(command, { ...receipt, replayed: true })).toBe(true);
      for (const change of [{ operationKey: id(99) }, { venueId: id(99) }, { canonicalPayload: "{}" }, { extra: 1 },
        { postState: { ...receipt.postState, remainingMl: 1 } }, { kind: "physical_service" }]) {
        expect(matchDisposalReceipt(command, { ...receipt, ...change })).toBe(false);
      }
    }
  });
  it("writes the canonical payload in schema order whatever order the keys arrive in", () => {
    const command = createDisposalCommand(bottle, scope, broken);
    expect(canonicalDisposalPayload(Object.fromEntries(Object.entries(command).reverse()))).toBe(canonicalDisposalPayload(command));
    expect(Object.keys(disposalCommandSchema.parse(command)).slice(-3)).toEqual(["kind", "reason", "note"]);
  });
});

describe("comps on pours", () => {
  const input = { operationKey: key, reason: "guest", note: null };
  const command = createPourCompCommand(pour, scope, input);
  const receipt = { version: 1, kind: "pour_comp", ...scope, operationKey: key, canonicalPayload: canonicalPourCompPayload(command),
    compId: id(91), pourEventId: pour.eventId, stockEffect: "none", replayed: false };
  it("names the pour and its amount", () => {
    expect(command).toMatchObject({ kind: "comp", pourEventId: pour.eventId, amountMl: 150, reason: "guest", note: null });
    expect(() => createPourCompCommand({ ...pour, kind: "waste" }, scope, input)).toThrow("pour_required");
    expect(() => createPourCompCommand(pour, { ...scope, venueId: id(99) }, input)).toThrow("scope_mismatch");
    expect(() => createPourCompCommand(pour, scope, { ...input, reason: "other" })).toThrow();
    expect(() => createPourCompCommand(pour, scope, { ...input, reason: "broken" })).toThrow();
  });
  it("accepts only its own receipt with no stock effect", () => {
    expect(matchPourCompReceipt(command, receipt)).toBe(true);
    for (const change of [{ stockEffect: "ledger" }, { pourEventId: id(99) }, { tenantId: id(99) }, { canonicalPayload: "{}" }]) {
      expect(matchPourCompReceipt(command, { ...receipt, ...change })).toBe(false);
    }
  });
  it("travels as a physical request bound to its key and scope", () => {
    const disposal = createDisposalCommand(bottle, scope, broken);
    const base = { version: 1, actorUserId: id(70), scope, operationKey: key };
    const comp = physicalRequestSchema.parse({ ...base, action: "comp", command });
    const writeOff = physicalRequestSchema.parse({ ...base, action: "write_off", command: disposal });
    expect([commandPayload(comp), commandPayload(writeOff)]).toEqual([canonicalPourCompPayload(command), canonicalDisposalPayload(disposal)]);
    expect([matchesPhysicalReceipt(comp, receipt), matchesPhysicalReceipt(writeOff, receiptFor(disposal, bottle))]).toEqual([true, true]);
    expect([matchesPhysicalReceipt(writeOff, receipt), matchesPhysicalReceipt(comp, receiptFor(disposal, bottle))]).toEqual([false, false]);
    for (const [action, value] of [["comp", command], ["write_off", disposal]] as const) {
      expect(physicalRequestSchema.safeParse({ ...base, action, command: value, operationKey: id(99) }).success).toBe(false);
      expect(physicalRequestSchema.safeParse({ ...base, action, command: value, scope: { ...scope, venueId: id(99) } }).success).toBe(false);
    }
  });
});

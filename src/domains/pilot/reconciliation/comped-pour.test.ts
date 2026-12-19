import { describe, expect, it } from "vitest";
import { ReconciliationError, type ReconciliationInput } from "./contract";
import { reconcile } from "./index";
import {
  chain, id, link, loss, named, only, pour, sale, shift, table, undo,
} from "./fixtures.test-helper";

// Inside the second window, after the first cutoff.
const later = "2026-01-02T09:00:00.000000Z";
const comp = loss("comp", 41, 150, pour.id);

describe("a comp served as a pour", () => {
  it("one comped glass recorded as a pour and a bound comp reduces the physical balance exactly once and offers no unmatched pour", () => {
    const row = only(reconcile(shift(1350, { events: [pour], movements: [comp] })));
    expect(table(row)).toEqual([1350, 1350, 1350, 0, 0]);
    expect(row.candidates).toEqual([]);
    expect(row.effects).toEqual([
      { id: comp.id, kind: "comp", commercialDeltaMl: -150, physicalDeltaMl: 0, reversesId: null, documentsId: pour.id },
      { id: pour.id, kind: "pour", commercialDeltaMl: 0, physicalDeltaMl: -150, reversesId: null, documentsId: null },
    ]);
  });

  it("keeps the meaning of a standalone comp next to an unmatched pour", () => {
    const row = only(reconcile(shift(1350, { events: [pour], movements: [loss("comp", 41, 150)] })));
    expect(table(row)).toEqual([1350, 1200, 1350, 0, 0]);
    expect(named(row)).toEqual([["unmatched_pour", 0, [pour.id]]]);
  });

  it("restores only the physical side when the comped pour is undone", () => {
    const row = only(reconcile(shift(1500, { events: [pour, undo], movements: [comp] })));
    expect(table(row)).toEqual([1350, 1500, 1500, 150, 150]);
    expect(row.candidates).toEqual([]);
    // The same as a sale linked to a pour that is undone in the window.
    const sold = only(reconcile(shift(1500, { observations: [sale], events: [pour, undo], links: [link] })));
    expect([table(sold), sold.candidates]).toEqual([table(row), []]);
  });

  it("deducts each side once across two windows when the comp follows the pour", () => {
    const [first, second] = chain({ events: [pour], movements: [{ ...comp, occurredAt: later }] }, 1350, 1350)
      .map(input => only(reconcile(input)));
    // A comp after cutoff is evidence only, so the first window still offers the pour.
    expect(table(first)).toEqual([1500, 1350, 1350, -150, 0]);
    expect(named(first)).toEqual([["unmatched_pour", -150, [pour.id]]]);
    expect(table(second)).toEqual([1200, 1350, 1350, 150, 0]);
    expect(named(second)).toEqual([["pour_in_earlier_window", 150, [pour.id, comp.id]]]);
  });

  it("deducts each side once across two windows when the pour follows the comp", () => {
    const [firstInput, secondInput] = chain({ events: [{ ...pour, occurredAt: later }], movements: [comp] }, 1500, 1350);
    const first = only(reconcile(firstInput));
    const second = reconcile(secondInput);
    expect(table(first)).toEqual([1350, 1500, 1500, 150, 0]);
    expect(named(first)).toEqual([["pour_after_cutoff", 150, [pour.id, comp.id]]]);
    expect(table(only(second))).toEqual([1500, 1350, 1350, -150, 0]);
    expect(named(only(second))).toEqual([["comp_in_earlier_window", -150, [pour.id, comp.id]]]);
    // The earlier comp names the timing difference, so the hash pins it.
    secondInput.movements[0].id = id(42);
    expect(reconcile(secondInput).inputSha256).not.toBe(second.inputSha256);
  });

  const first = shift(1500).packages[0];
  const second = { ...first, packageId: id(44), count: { ...first.count, eventIds: [id(59)] } };
  const refused: [string, Partial<ReconciliationInput>][] = [
    ["a missing pour", { events: [], movements: [comp] }],
    ["a pour of a different amount", { events: [pour], movements: [loss("comp", 41, 100, pour.id)] }],
    ["a pour of another package", { packages: [first, second], events: [pour],
      movements: [{ ...comp, packageId: second.packageId }] }],
    ["a pour already bound", { events: [pour], movements: [comp, loss("comp", 42, 150, pour.id)] }],
    ["an undo of a pour", { events: [pour, undo], movements: [loss("comp", 41, 150, undo.id)] }],
    ["a pour also linked to a sale", { observations: [sale], events: [pour], links: [link], movements: [comp] }],
    ["a pour, for waste", { events: [pour], movements: [loss("waste", 41, 150, pour.id)] }],
    ["a pour, for breakage", { events: [pour], movements: [loss("breakage", 41, 150, pour.id)] }],
  ];
  it.each(refused)("refuses a binding to %s", (_, changes) => {
    expect(() => reconcile(shift(1500, changes))).toThrow(new ReconciliationError("invalid_loss_binding"));
  });
});

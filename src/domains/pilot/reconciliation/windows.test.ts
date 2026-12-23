import { describe, expect, it } from "vitest";
import type { Balance, ReconciliationInput, ReconciliationResult } from "./contract";
import { reconcile } from "./index";
import {
  abstention, after, before, chain, correction, cutoff, early, id, link, loss, named, only, pour,
  receipt, refund, reverse, sale, table, transfer, undo, voided,
} from "./fixtures.test-helper";

// Inside the second window, after the first cutoff.
const later = "2026-01-02T09:00:00.000000Z";
const ids = (...values: string[]) => [...values].sort();

function both([first, second]: [ReconciliationInput, ReconciliationInput]) {
  const results = [reconcile(first), reconcile(second)];
  return results.map(only);
}
const reduction = (rows: Balance[]) => rows.reduce((sum, row) => sum + row.openingMl - row.expectedMl, 0);

describe("two chained windows: the count at the first cutoff opens the second", () => {
  it("one sale before the first cutoff and its pour and link after it reduce expected stock exactly once", () => {
    const pool = {
      observations: [sale],
      events: [{ ...pour, occurredAt: later }],
      links: [{ ...link, linkedAt: later }],
    };
    const [first, second] = both(chain(pool, 1500, 1350));
    expect(second.openingMl).toBe(first.countedMl);
    expect(table(first)).toEqual([1350, 1500, 1500, 150, 0]);
    expect(named(first)).toEqual([["pour_after_cutoff", 150, ids(sale.id, pour.id, link.id)]]);
    expect(table(second)).toEqual([1500, 1350, 1350, -150, 0]);
    expect(named(second)).toEqual([["sale_in_earlier_window", -150, ids(sale.id, pour.id, link.id)]]);
    expect(second.effects.map(item => item.id)).toEqual([pour.id]);
    expect(reduction([first, second])).toBe(150);
  });

  it("a pour before the first cutoff and its sale and link after it reduce expected stock exactly once", () => {
    const pool = {
      observations: [{ ...sale, occurredAt: later, recordedAt: later }],
      events: [pour],
      links: [{ ...link, linkedAt: later }],
    };
    const [first, second] = both(chain(pool, 1350, 1350));
    expect(table(first)).toEqual([1500, 1350, 1350, -150, 0]);
    expect(named(first)).toEqual([["unmatched_pour", -150, [pour.id]]]);
    expect(table(second)).toEqual([1200, 1350, 1350, 150, 0]);
    expect(named(second)).toEqual([["pour_in_earlier_window", 150, ids(sale.id, pour.id, link.id)]]);
    expect(second.links).toEqual([{ ...link, linkedAt: later, reversed: false }]);
    expect(reduction([first, second])).toBe(150);
  });

  it("a receipt before opening reversed inside the window applies the reversal once against the opening", () => {
    const pool = { movements: [receipt, { ...reverse, occurredAt: later }] };
    const [first, second] = both(chain(pool, 2250, 1500));
    expect(table(first)).toEqual([2250, 2250, 2250, 0, 0]);
    expect(named(first)).toEqual([["receipt_reversed_after_cutoff", 0, ids(receipt.id, reverse.id)]]);
    expect(table(second)).toEqual([1500, 1500, 1500, 0, 0]);
    expect(second.effects).toEqual([{
      id: reverse.id, kind: "reverse", commercialDeltaMl: -750, physicalDeltaMl: -750,
      reversesId: receipt.id, documentsId: null,
    }]);
    expect(named(second)).toEqual([["reversal_of_earlier_window", 0, ids(receipt.id, reverse.id)]]);
  });

  it("names both sides when the reversed receipt never arrived", () => {
    const pool = { movements: [receipt, { ...reverse, occurredAt: later }] };
    const [first, second] = both(chain(pool, 1500, 1500));
    expect(table(first)).toEqual([2250, 2250, 1500, -750, 0]);
    expect(named(first)).toEqual([["receipt_reversed_after_cutoff", -750, ids(receipt.id, reverse.id)]]);
    expect(table(second)).toEqual([750, 750, 1500, 750, 0]);
    expect(named(second)).toEqual([["reversal_of_earlier_window", 750, ids(receipt.id, reverse.id)]]);
  });

  it("a pour before opening undone inside the window restores the physical balance once", () => {
    const pool = { events: [pour, { ...undo, occurredAt: later }] };
    const [first, second] = both(chain(pool, 1350, 1350));
    expect(table(first)).toEqual([1500, 1350, 1350, -150, 0]);
    expect(first.effects.map(item => item.id)).toEqual([pour.id]);
    expect(table(second)).toEqual([1350, 1500, 1350, 0, 0]);
    expect(second.effects).toEqual([{
      id: undo.id, kind: "undo", commercialDeltaMl: 0, physicalDeltaMl: 150,
      reversesId: pour.id, documentsId: null,
    }]);
    expect(second.candidates).toEqual([]);
  });

  it("waste before opening undone inside the window restores both balances once and names it", () => {
    const pool = { events: [{ ...pour, kind: "waste" as const }, { ...undo, occurredAt: later }] };
    const [first, second] = both(chain(pool, 1350, 1350));
    expect(table(first)).toEqual([1350, 1350, 1350, 0, 0]);
    expect(table(second)).toEqual([1500, 1500, 1350, -150, 0]);
    expect(named(second)).toEqual([["reversal_of_earlier_window", -150, ids(pour.id, undo.id)]]);
  });

  it("an earlier write-off undone inside the window never explains a shortage, because the opening count left that bottle out", () => {
    const pool = { events: [{ ...pour, kind: "waste" as const, endedBottle: true as const }, { ...undo, occurredAt: later }] };
    const [, second] = both(chain(pool, 1350, 1350));
    expect(table(second)).toEqual([1500, 1500, 1350, -150, -150]);
    expect(second.candidates).toEqual([]);
  });

  it("books a transfer in one window and receives it in the next", () => {
    const pool = { movements: [{ ...transfer, receivedAt: later }] };
    const [first, second] = both(chain(pool, 1500, 2250));
    expect(table(first)).toEqual([2250, 1500, 1500, -750, 0]);
    expect(named(first)).toEqual([["transfer_not_received", -750, [transfer.id]]]);
    expect(table(second)).toEqual([1500, 2250, 2250, 750, 0]);
    expect(named(second)).toEqual([["transfer_booked_in_earlier_window", 750, [transfer.id]]]);
  });

  it("a loss documented in the next window deducts only where its event happened", () => {
    const waste = { ...pour, id: id(40), kind: "waste" as const, quantityMl: 40 };
    const pool = { events: [waste], movements: [{ ...loss("breakage", 41, 40, waste.id), occurredAt: later }] };
    const [first, second] = both(chain(pool, 1460, 1460));
    expect(table(first)).toEqual([1460, 1460, 1460, 0, 0]);
    expect(table(second)).toEqual([1460, 1460, 1460, 0, 0]);
    expect(second.effects).toEqual([{
      id: id(41), kind: "breakage", commercialDeltaMl: 0, physicalDeltaMl: 0, reversesId: null, documentsId: waste.id,
    }]);
  });

  it("two corrections race around the cutoff and a reversal follows the first", () => {
    const pool = { movements: [correction, { ...correction, id: id(42), deltaMl: 40, occurredAt: after },
      { ...reverse, reversesMovementId: correction.id, occurredAt: after }] };
    const [first, second] = both(chain(pool, 1500, 1500));
    expect(table(first)).toEqual([1410, 1410, 1500, 90, 90]);
    expect(first.effects.map(item => item.id)).toEqual([correction.id]);
    expect(table(second)).toEqual([1630, 1630, 1500, -130, -40]);
    expect(named(second)).toEqual([["reversal_of_earlier_window", -90, ids(correction.id, reverse.id)]]);
  });

  it("uses each sale for at most one return across adjacent windows", () => {
    const firstRefund = { ...refund, quantityMl: 150, occurredAt: cutoff };
    const secondVoid = { ...voided, occurredAt: later };
    const pool = { observations: [sale, firstRefund, secondVoid] };
    const [firstInput, secondInput] = chain(pool, 1500, 1650);
    const first = only(reconcile(firstInput));
    const secondResult = reconcile(secondInput);
    const second = only(secondResult);
    expect(table(first)).toEqual([1350, 1500, 1500, 150, 0]);
    expect(named(first)).toEqual([
      ["void_or_refund", 0, [firstRefund.id]],
      ["void_or_refund", 150, ids(firstRefund.id, sale.id)],
    ]);
    expect(table(second)).toEqual([1500, 1500, 1650, 150, 150]);
    expect(named(second)).toEqual([["void_or_refund", 0, [secondVoid.id]]]);
    secondInput.observations = [sale, { ...firstRefund, id: id(49) }, secondVoid];
    expect(reconcile(secondInput).inputSha256).not.toBe(secondResult.inputSha256);
  });

  it("lets a second-window return take an older unused sale when the first window used the newer one", () => {
    const olderSale = { ...sale, id: id(43), sourceEventId: "line-old", occurredAt: early, recordedAt: early };
    const firstRefund = { ...refund, quantityMl: 150, occurredAt: cutoff };
    const secondVoid = { ...voided, occurredAt: later };
    const pool = { observations: [olderSale, sale, firstRefund, secondVoid] };
    const [first, second] = both(chain(pool, 1500, 1650));
    expect(named(first)).toEqual([
      ["void_or_refund", 0, [firstRefund.id]],
      ["void_or_refund", 150, ids(firstRefund.id, sale.id)],
    ]);
    expect(named(second)).toEqual([
      ["void_or_refund", 0, [secondVoid.id]],
      ["void_or_refund", 150, ids(secondVoid.id, olderSale.id)],
    ]);
  });

  it("does not let an earlier return consume a sale that became unlinked only after opening", () => {
    const firstRefund = { ...refund, quantityMl: 150, occurredAt: cutoff };
    const secondVoid = { ...voided, occurredAt: later };
    const pool = {
      observations: [sale, firstRefund, secondVoid],
      events: [pour, { ...undo, occurredAt: later }],
      links: [link],
    };
    const [first, second] = both(chain(pool, 1350, 1500));
    expect(named(first)).toEqual([["void_or_refund", 0, [firstRefund.id]]]);
    expect(named(second)).toEqual([
      ["void_or_refund", 0, [secondVoid.id]],
      ["void_or_refund", 150, ids(secondVoid.id, sale.id)],
    ]);
  });
});

type Probe = (row: Balance, result: ReconciliationResult) => boolean;
const effectOf = (rowId: string, field?: "commercialDeltaMl" | "physicalDeltaMl"): Probe =>
  row => row.effects.some(item => item.id === rowId && (!field || item[field] !== 0));
const kinds: [string, (at: string) => Partial<ReconciliationInput>, Probe][] = [
  ["receive", at => ({ movements: [{ ...receipt, occurredAt: at }] }), effectOf(receipt.id)],
  ["transfer booking", at => ({ movements: [{ ...transfer, occurredAt: at, receivedAt: at }] }),
    effectOf(transfer.id, "commercialDeltaMl")],
  ["transfer arrival", at => ({ movements: [{ ...transfer, receivedAt: at }] }),
    effectOf(transfer.id, "physicalDeltaMl")],
  ["transfer out", at => ({ movements: [{ ...receipt, kind: "transfer_out", occurredAt: at }] }), effectOf(receipt.id)],
  ["waste movement", at => ({ movements: [{ ...loss("waste", 43, 30), occurredAt: at }] }), effectOf(id(43))],
  ["breakage movement", at => ({ movements: [{ ...loss("breakage", 43, 30), occurredAt: at }] }), effectOf(id(43))],
  ["comp movement", at => ({ movements: [{ ...loss("comp", 43, 30), occurredAt: at }] }), effectOf(id(43))],
  ["correction", at => ({ movements: [{ ...correction, occurredAt: at }] }), effectOf(correction.id)],
  ["reverse", at => ({ movements: [receipt, { ...reverse, occurredAt: at }] }), effectOf(reverse.id)],
  ["sale", at => ({ observations: [{ ...sale, occurredAt: at, recordedAt: at }] }), effectOf(sale.id)],
  ["void", at => ({ observations: [{ ...voided, occurredAt: at }] }), effectOf(voided.id)],
  ["refund", at => ({ observations: [{ ...refund, occurredAt: at }] }), effectOf(refund.id)],
  ["unmapped line", at => ({ unmapped: [{ ...abstention, occurredAt: at }] }),
    (_, result) => result.unmapped.some(line => line.id === abstention.id)],
  ["pour", at => ({ events: [{ ...pour, occurredAt: at }] }), effectOf(pour.id)],
  ["waste event", at => ({ events: [{ ...pour, kind: "waste", occurredAt: at }] }), effectOf(pour.id)],
  ["undo", at => ({ events: [pour, { ...undo, occurredAt: at }] }), effectOf(undo.id)],
  ["link", at => ({ ...{ observations: [sale], events: [pour] }, links: [{ ...link, linkedAt: at }] }),
    row => row.links.some(item => item.id === link.id)],
];

describe("each row belongs to exactly one of two adjacent windows", () => {
  it.each(kinds)("%s exactly at the boundary belongs to the earlier window, one microsecond later to the next", (_, rows, probe) => {
    for (const [at, owner] of [[cutoff, 0], [after, 1]] as const) {
      const results = chain(rows(at), 1500, 1500).map(input => reconcile(input));
      expect(results.map(result => probe(only(result), result))).toEqual([owner === 0, owner === 1]);
    }
    const [, next] = chain(rows(before), 1500, 1500).map(input => reconcile(input));
    expect(probe(only(next), next)).toBe(false);
  });
});

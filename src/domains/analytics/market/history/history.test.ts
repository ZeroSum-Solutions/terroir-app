import { describe, expect, it } from "vitest";

import { purchasingRowSchema } from "./contract";
import { buildPurchasingHistory, historyWindow } from "./history";
import {
  count, daysAgo, delivery, facts, id, LOT, lot, NOW, PACKAGE, pour, RECEIPT, sealed, sealedCount, undo, waste, WINDOW,
} from "./history.fixtures.test-helper";
import type { HistoryFacts } from "./facts";

function only(overrides: Partial<HistoryFacts>, window = WINDOW) {
  const { rows } = buildPurchasingHistory(facts(overrides), window);
  expect(rows).toHaveLength(1);
  return purchasingRowSchema.parse(rows[0]);
}

describe("usage from the ledger", () => {
  it("gives the known answers for a fixed history", () => {
    const row = only({
      events: [pour(150, 1), pour(150, 10), pour(400, 27), pour(150, 29)],
      stock: { sealed: [sealed(4)], open: [{ lotId: LOT, packageId: PACKAGE, remainingMl: 300 }], unseenLotIds: [] },
    });
    expect(row).toMatchObject({
      windowStart: daysAgo(28), windowEnd: daysAgo(0), asOf: daysAgo(0), firstReceivedAt: daysAgo(60),
      usageMl: 700, wasteMl: 0, countAdjustmentMl: 0,
      averageDaily: { ml: 25, overDays: 28 },
      onHand: { state: "known", ml: 3300, sealedPackages: 4, openMl: 300 },
      daysOfSupply: { state: "known", days: 132 },
      evidence: { pours: 3, wastes: 0, undone: 0, countAdjustments: 0, receipts: 1 },
    });
    expect(row).not.toHaveProperty("cost");
  });

  it("uses the 7 and 90 day windows and includes both ends", () => {
    const events = [pour(70, 0), pour(70, 7), pour(100, 8), pour(200, 60), pour(300, 91)];
    expect(only({ events }, historyWindow(7, NOW))).toMatchObject({ usageMl: 140, averageDaily: { ml: 20, overDays: 7 } });
    expect(only({ events, lots: [lot({ receivedAt: daysAgo(120) })] }, historyWindow(90, NOW))).toMatchObject({ usageMl: 440 });
  });

  it("takes a full undo off its pour and a partial one by the volume restored", () => {
    const full = pour(150, 5), partial = pour(200, 4);
    expect(only({ events: [full, undo(full, 150, 3), partial, undo(partial, 50, 3)] })).toMatchObject({
      usageMl: 150, evidence: { pours: 1, undone: 1 },
    });
  });

  it("nets an undo that falls outside the window", () => {
    const kept = pour(150, 5), older = pour(150, 40), later = pour(300, 2);
    // The older pour is outside the window, so taking it back inside the window must not lower this window's usage.
    expect(only({ events: [kept, undo(older, 150, 6)] })).toMatchObject({ usageMl: 150, evidence: { pours: 1, undone: 0 } });
    // Recorded after the window closed, but it takes back a pour inside it.
    expect(only({ events: [kept, later, undo(later, 300, -1)] })).toMatchObject({ usageMl: 150, evidence: { pours: 1, undone: 1 } });
  });

  it("keeps waste apart from usage and nets its undo", () => {
    const spilled = waste(100, 3), corked = waste(750, 2);
    expect(only({ events: [spilled, corked, undo(spilled, 100, 1), pour(150, 1)] })).toMatchObject({
      usageMl: 150, wasteMl: 750, evidence: { pours: 1, wastes: 1, undone: 1 },
    });
  });

  it("shows count corrections as adjustments, never as usage", () => {
    const row = only({ events: [count(400, 250, 3), sealedCount(6, 4, 3), sealedCount(4, 5, 2), count(250, 250, 1)] });
    expect(row).toMatchObject({ usageMl: 0, wasteMl: 0, countAdjustmentMl: -150 - 1500 + 750,
      daysOfSupply: { state: "no_usage" }, evidence: { pours: 0, countAdjustments: 3 } });
  });

  it("counts finished lots through their receipt lineage", () => {
    const row = only({ lots: [lot(), delivery(1, { receivedAt: daysAgo(20) })], events: [pour(750, 25), pour(150, 2, { lotId: id(101) })],
      stock: { sealed: [sealed(0), sealed(2, id(101))], open: [], unseenLotIds: [] } });
    expect(row).toMatchObject({ usageMl: 900, onHand: { ml: 1500, sealedPackages: 2 }, evidence: { receipts: 2 } });
  });

  it("refuses facts that do not fit together instead of guessing", () => {
    const poured = pour(100, 2);
    expect(() => only({ events: [poured, undo(poured, 150, 1)] })).toThrow("undo_invalid");
    expect(() => only({ events: [poured, undo(poured, 60, 1), undo(poured, 60, 1)] })).toThrow("undo_invalid");
    expect(() => only({ events: [{ ...undo(poured, 100, 1), reversesEventId: null } as typeof poured] })).toThrow("undo_invalid");
    expect(() => only({ events: [pour(100, 2, { lotId: id(999) })] })).toThrow("facts_inconsistent");
    expect(() => only({ events: [pour(-100, 2)] })).toThrow("event_volume_invalid");
  });
});

describe("days of supply", () => {
  it("gives no figure for a venue five days old", () => {
    const row = only({ lots: [lot({ receivedAt: daysAgo(5) })], events: [pour(150, 1)] });
    expect(row).toMatchObject({ usageMl: 150, averageDaily: null, daysOfSupply: { state: "not_enough_history" } });
  });

  it("starts giving figures at exactly 14 days, over the days there were", () => {
    expect(only({ lots: [lot({ receivedAt: daysAgo(13.9) })], events: [pour(140, 1)] }).daysOfSupply.state).toBe("not_enough_history");
    expect(only({ lots: [lot({ receivedAt: daysAgo(14) })], events: [pour(140, 1)] })).toMatchObject({
      averageDaily: { ml: 10, overDays: 14 }, daysOfSupply: { state: "known", days: 300 },
    });
  });

  it("averages a newly arrived wine over the days it was here, at least one", () => {
    const old = delivery(1, { packageId: id(201), receivedAt: daysAgo(90) });
    const rowFor = (days: number) => buildPurchasingHistory(facts({ lots: [lot({ receivedAt: daysAgo(days) }), old],
      events: [pour(600, days / 2)] }), WINDOW).rows.find((row) => row.packageId === PACKAGE)!;
    expect(rowFor(4)).toMatchObject({ averageDaily: { ml: 150, overDays: 4 }, daysOfSupply: { state: "known", days: 20 } });
    expect(rowFor(0.5)).toMatchObject({ averageDaily: { ml: 600, overDays: 1 }, daysOfSupply: { state: "known", days: 5 } });
  });

  it("names zero usage, and says zero days only when the shelf is empty", () => {
    expect(only({}).daysOfSupply).toEqual({ state: "no_usage" });
    expect(only({ events: [pour(150, 1)], stock: { sealed: [sealed(0)], open: [], unseenLotIds: [] } })).toMatchObject({
      onHand: { state: "known", ml: 0 }, daysOfSupply: { state: "known", days: 0 },
    });
  });

  it("never says zero days, or zero a day, while wine is left or was used", () => {
    // 15 litres used in 28 days, about 536 ml a day, and 50 ml left in an open bottle: 0.09 of a day.
    const events = Array.from({ length: 20 }, () => pour(750, 1));
    const left = (remainingMl: number) =>
      ({ sealed: [sealed(0)], open: [{ lotId: LOT, packageId: PACKAGE, remainingMl }], unseenLotIds: [] });
    expect(only({ events, stock: left(50) })).toMatchObject({ averageDaily: { ml: 535.7 }, onHand: { state: "known", ml: 50 } });
    expect(only({ events, stock: left(50) }).daysOfSupply).toEqual({ state: "known", days: 0.1, underOneTenth: true });
    expect(only({ events, stock: left(54) }).daysOfSupply).toEqual({ state: "known", days: 0.1 });
    // 1 ml in 28 days is 0.036 ml a day.
    expect(only({ events: [pour(1, 1)] }).averageDaily).toEqual({ ml: 0.1, underOneTenth: true, overDays: 28 });
    expect(only({}).averageDaily).toEqual({ ml: 0, overDays: 28 });
  });

  it("rounds down so the figure never promises more than the stock covers", () => {
    // One 750 ml bottle: 2,999 ml used in 28 days gives 7.002 days, 3,001 ml gives 6.997.
    const daysFor = (parts: number[]) => only({ events: parts.map((ml) => pour(ml, 1)), stock: { sealed: [sealed(1)], open: [], unseenLotIds: [] } }).daysOfSupply;
    expect(daysFor([28])).toEqual({ state: "known", days: 750 });
    expect(daysFor([750, 750, 750, 749])).toEqual({ state: "known", days: 7 });
    expect(daysFor([750, 750, 750, 750, 1])).toEqual({ state: "known", days: 6.9 });
  });

  it("says stock is unknown when it was not read or a standing lot has no balance", () => {
    const events = [pour(150, 1)];
    for (const overrides of [{ stock: null }, { stock: { sealed: [], open: [], unseenLotIds: [] } },
      { lots: [lot(), delivery(1)], stock: { sealed: [sealed(3)], open: [], unseenLotIds: [] } }] satisfies Partial<HistoryFacts>[]) {
      expect(only({ events, ...overrides })).toMatchObject({ usageMl: 150, onHand: { state: "unknown" }, daysOfSupply: { state: "stock_unknown" } });
    }
  });
});

describe("cost and receipts", () => {
  const cost = (n: number, amountMinor: string, currency = "USD") =>
    ({ receiptId: id(300 + n), receiptLineId: id(400 + n), amountMinor, currency });
  const lots = [lot({ receivedAt: daysAgo(60) }), delivery(1, { receivedAt: daysAgo(30) }), delivery(2, { receivedAt: daysAgo(3) })];
  const stock = { sealed: [sealed(1), sealed(1, id(101)), sealed(1, id(102))], open: [], unseenLotIds: [] };

  it("compares the latest delivery with the one before it, whatever the read order", () => {
    expect(only({ lots, stock, costs: [cost(2, "2250"), cost(0, "1000"), cost(1, "2000")] }).cost).toEqual({
      state: "compared", changeMinor: "250", changePercent: "12.5",
      latest: { amountMinor: "2250", currency: "USD", receiptId: id(302), receivedAt: daysAgo(3) },
      previous: { amountMinor: "2000", currency: "USD", receiptId: id(301), receivedAt: daysAgo(30) },
    });
  });

  it("leaves a reversed receipt out, and dates its replacement by the delivery it corrects", () => {
    // The first delivery was typed in wrong and corrected yesterday. It is still the oldest delivery.
    const corrected = delivery(3, { receivedAt: daysAgo(1), correctsReceiptId: RECEIPT });
    const row = only({
      lots: [...lots, corrected], reversedReceiptIds: new Set([RECEIPT, id(302)]),
      stock: { sealed: [...stock.sealed, sealed(1, id(103))], open: [], unseenLotIds: [] },
      costs: [cost(0, "9999"), cost(1, "2000"), cost(2, "5000"), cost(3, "1600")],
    });
    expect(row.firstReceivedAt).toBe(daysAgo(60));
    expect(row.evidence.receipts).toBe(2);
    expect(row.cost).toMatchObject({ state: "compared", latest: { receiptId: id(301), amountMinor: "2000" },
      previous: { receiptId: id(303), amountMinor: "1600", receivedAt: daysAgo(60) }, changePercent: "25.0" });
  });

  it("orders two deliveries recorded in the same millisecond", () => {
    // The ids run against the times, so only the microseconds can give this order.
    const at = (n: number, micros: string) => delivery(n, { receivedAt: `2026-11-20T10:00:00.123${micros}+00:00` });
    const row = only({ lots: [lot(), at(1, "900"), at(2, "1")], stock, costs: [cost(1, "2000"), cost(2, "1000")] });
    expect(row.cost).toMatchObject({ latest: { receiptId: id(301), receivedAt: "2026-11-20T10:00:00.123Z" }, previous: { receiptId: id(302) } });
  });

  it("refuses records that do not describe one moment", () => {
    const replacement = delivery(1, { correctsReceiptId: RECEIPT });
    const torn: Partial<HistoryFacts>[] = [
      { reversedReceiptIds: new Set([id(309)]) },
      { lots: [lot(), replacement], stock },
      { lots: [replacement], stock: null },
      { stock: { sealed: [sealed(1), sealed(1, id(109))], open: [], unseenLotIds: [] } },
      { stock: { sealed: [sealed(1)], open: [{ lotId: id(109), packageId: PACKAGE, remainingMl: 1 }], unseenLotIds: [] } },
      { costs: [cost(9, "1000")] },
    ];
    for (const overrides of torn) expect(() => only(overrides)).toThrow("facts_inconsistent");
  });

  it("names mixed currency, one cost and no cost", () => {
    expect(only({ lots, stock, costs: [cost(1, "2000", "EUR"), cost(2, "2100")] }).cost).toMatchObject({ state: "currency_mismatch" });
    expect(only({ lots, stock, costs: [cost(1, "2000")] }).cost).toMatchObject({ state: "no_comparison", latest: { amountMinor: "2000" } });
    expect(only({ lots, stock, costs: [] }).cost).toEqual({ state: "no_cost" });
  });

  it("keeps exact minor units past the safe-integer range, and gives no percentage from zero", () => {
    expect(only({ lots, stock, costs: [cost(1, "9007199254740993"), cost(2, "9007199254740992")] }).cost)
      .toMatchObject({ changeMinor: "-1", changePercent: "0.0" });
    expect(only({ lots, stock, costs: [cost(1, "0"), cost(2, "500")] }).cost).toMatchObject({ changeMinor: "500", changePercent: null });
    expect(only({ lots, stock, costs: [cost(1, "800"), cost(2, "700")] }).cost).toMatchObject({ changeMinor: "-100", changePercent: "-12.5" });
  });

  it("refuses two costs for one receipt", () => {
    expect(() => only({ lots, stock, costs: [cost(1, "1"), cost(1, "2")] })).toThrow("cost_invalid");
  });

  it("leaves out a wine whose only receipt was reversed", () => {
    expect(buildPurchasingHistory(facts({ reversedReceiptIds: new Set([RECEIPT]) }), WINDOW)).toEqual({ historyStart: null, rows: [] });
  });

  it("returns nothing for a venue with no deliveries", () => {
    expect(buildPurchasingHistory(facts({ lots: [], stock: { sealed: [], open: [], unseenLotIds: [] } }), WINDOW)).toEqual({ historyStart: null, rows: [] });
  });
});

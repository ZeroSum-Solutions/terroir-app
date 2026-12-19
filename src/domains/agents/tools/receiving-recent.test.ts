import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "./index";
import type { ReceivingRecentOutput } from "./receiving-recent";
import { context, costRow, fakePorts, id, identity, OTHER_VENUE, receiptLine } from "./fixtures.test-helper";

const receipts = [
  receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z"),
  receiptLine(1, 2, 12, "2026-06-01T10:00:00.000Z"),
  receiptLine(2, 1, 3, "2026-06-10T10:00:00.000Z"),
  receiptLine(3, 3, 24, "2026-06-12T10:00:00.000Z", { reversed: true, reversedAt: "2026-06-12T11:00:00.000Z" }),
  receiptLine(4, 1, 1, "2026-01-05T10:00:00.000Z"),
];

async function run(input: object = {}, options: { canSeeCost?: boolean; maxRows?: number; data?: Parameters<typeof fakePorts>[0] } = {}) {
  const { ports, calls } = fakePorts({ receipts, costs: [costRow(1, 1), costRow(2, 2, { amountMinor: null })], ...options.data });
  const result = await createReadToolRegistry(ports)
    .run(context({ canSeeCost: options.canSeeCost, maxRows: options.maxRows }), "receiving_recent", input);
  return { ...result, data: result.data as ReceivingRecentOutput, calls };
}

describe("receiving_recent", () => {
  it("lists receipts newest first, inside the window, with totals that skip reversed receipts", async () => {
    const { data, evidence, truncated } = await run();
    expect(truncated).toBe(false);
    expect(data.since).toBe("2026-05-16T12:00:00.000Z");
    expect(data.receipts.map((row) => row.receiptId)).toEqual([id(603), id(602), id(601)]);
    expect(data.receipts[2]).toMatchObject({ sourceRef: "INV-1", packagesReceived: 18, lines: [
      { packageId: identity(1).packageId, packageCount: 6 }, { packageId: identity(2).packageId, packageCount: 12 }] });
    expect(data.totals).toEqual({ receipts: 2, packagesReceived: 21, reversedReceipts: 1 });
    expect(evidence.map((ref) => ref.kind)).toEqual(["receipt_line", "receipt_line", "receipt_line", "receipt_line"]);
    expect(evidence.find((ref) => ref.id === `${id(601)}:${identity(2).packageId}`)).toMatchObject({ asOf: "2026-06-01T10:00:00.000Z" });
  });

  it("widens the window on request and filters to one package", async () => {
    const all = await run({ days: 365 });
    expect(all.data.receipts).toHaveLength(4);
    const one = await run({ packageId: identity(1).packageId, days: 365 });
    expect(one.data.receipts.map((row) => row.receiptId)).toEqual([id(602), id(601), id(604)]);
    expect(one.data.totals).toEqual({ receipts: 3, packagesReceived: 10, reversedReceipts: 0 });
  });

  it("hides cost without the right: the field is absent and the cost port is never called", async () => {
    const { data, calls } = await run();
    for (const receipt of data.receipts) expect("costs" in receipt).toBe(false);
    expect(JSON.stringify(data)).not.toMatch(/cost|price|amount|currency/i);
    expect(calls.map((call) => call.port)).toEqual(["receiving"]);
  });

  it("shows recorded cost components with the right, unsummed, unresolved as null", async () => {
    const { data, evidence, calls } = await run({}, { canSeeCost: true });
    // Four line rows are shown, so cost components get the remaining 46 of the 50-row budget.
    expect(calls.find((call) => call.port === "costs")?.args.slice(1)).toEqual([[id(603), id(602), id(601)], 46]);
    const byId = new Map(data.receipts.map((row) => [row.receiptId, row]));
    expect(byId.get(id(601))?.costs).toEqual([{ costId: id(701), component: "product", basis: "line_total", amountMinor: "12345", currency: "EUR" }]);
    expect(byId.get(id(602))?.costs).toEqual([expect.objectContaining({ amountMinor: null })]);
    expect(byId.get(id(603))?.costs).toEqual([]);
    expect(evidence.filter((ref) => ref.kind === "receipt_cost").map((ref) => ref.id)).toEqual([id(702), id(701)]);
  });

  it("caps receipts at maxRows, marks truncated and drops the period total", async () => {
    const { data, truncated } = await run({}, { maxRows: 2 });
    expect(truncated).toBe(true);
    expect(data.receipts.map((row) => row.receiptId)).toEqual([id(603), id(602)]);
    expect(data.totals).toBeUndefined();
  });

  it("caps lines inside a receipt and drops that receipt's total", async () => {
    const wide = Array.from({ length: 4 }, (_, n) => receiptLine(9, n + 1, 1, "2026-06-14T10:00:00.000Z"));
    const { data, truncated, evidence } = await run({}, { maxRows: 2, data: { receipts: wide } });
    expect(truncated).toBe(true);
    expect(data.receipts[0].lines).toHaveLength(2);
    expect(data.receipts[0].packagesReceived).toBeUndefined();
    expect(evidence).toHaveLength(2);
  });

  it("spends one row budget across receipts, newest first, and cuts where it runs out", async () => {
    const many = [1, 2, 3].flatMap((receipt) => [1, 2, 3].map((wine) =>
      receiptLine(receipt, wine, 2, `2026-06-0${receipt}T10:00:00.000Z`)));
    const { data, truncated, evidence } = await run({}, { maxRows: 5, data: { receipts: many } });
    expect(truncated).toBe(true);
    expect(data.receipts.map((row) => [row.receiptId, row.lines.length])).toEqual([[id(603), 3], [id(602), 2]]);
    expect(data.receipts[0].packagesReceived).toBe(6);
    expect(data.receipts[1].packagesReceived).toBeUndefined();
    expect(data.totals).toBeUndefined();
    expect(data.receipts.reduce((sum, row) => sum + row.lines.length, 0)).toBeLessThanOrEqual(5);
    expect(evidence).toHaveLength(5);
  });

  it("answers an empty window with an empty list, not a refusal", async () => {
    const { data, evidence, truncated } = await run({ days: 1 });
    expect(data.receipts).toEqual([]);
    expect(data.totals).toBeUndefined();
    expect(evidence).toEqual([]);
    expect(truncated).toBe(false);
  });

  it("marks truncated when the cost read was cut, and leaves unread receipts without a cost list", async () => {
    const costs = [costRow(1, 1), costRow(2, 1), costRow(3, 1)];
    const two = [receipts[0], receipts[2]];
    const { truncated, data } = await run({}, { canSeeCost: true, maxRows: 4, data: { costs, receipts: two } });
    expect(truncated).toBe(true);
    const byId = new Map(data.receipts.map((row) => [row.receiptId, row]));
    expect(byId.get(id(601))?.costs).toHaveLength(2);
    expect(byId.get(id(602))).not.toHaveProperty("costs");
    // The line totals are complete, so they stay.
    expect(data.totals).toEqual({ receipts: 2, packagesReceived: 9, reversedReceipts: 0 });
  });

  it("skips the cost read when lines used the whole budget", async () => {
    const { truncated, data, calls } = await run({}, { canSeeCost: true, maxRows: 4 });
    expect(truncated).toBe(true);
    for (const receipt of data.receipts) expect(receipt).not.toHaveProperty("costs");
    expect(calls.map((call) => call.port)).toEqual(["receiving"]);
  });

  it("clips a long evidence label instead of failing the output check", async () => {
    const long = receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z", { wineName: "W".repeat(1000) });
    const { evidence } = await run({}, { data: { receipts: [long] } });
    expect(evidence[0].label.length).toBe(500);
  });

  it("refuses a foreign receipt or cost row", async () => {
    await expect(run({}, { data: { receipts: [receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z", { venueId: OTHER_VENUE })] } }))
      .rejects.toMatchObject({ code: "scope_mismatch" });
    await expect(run({}, { canSeeCost: true, data: { costs: [costRow(1, 1, { venueId: OTHER_VENUE })] } }))
      .rejects.toMatchObject({ code: "scope_mismatch" });
  });

  it("rejects a window outside 1 to 365 days", async () => {
    await expect(run({ days: 0 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(run({ days: 4000 })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

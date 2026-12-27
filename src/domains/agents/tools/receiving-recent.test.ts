import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "./index";
import type { ReceivingRecentOutput } from "./receiving-recent";
import { context, costRow, fakePorts, id, identity, isPlainJson, OTHER_VENUE, receiptLine, reversed } from "./fixtures.test-helper";

const receipts = [
  receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z"),
  receiptLine(1, 2, 12, "2026-06-01T10:00:00.000Z"),
  receiptLine(2, 1, 3, "2026-06-10T10:00:00.000Z"),
  reversed(receiptLine(3, 3, 24, "2026-06-12T10:00:00.000Z"), 3, "2026-06-12T11:00:00.000Z"),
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
    expect(data.receipts[2]).not.toHaveProperty("sourceRef");
    expect(data.receipts[2]).toMatchObject({ reversedAt: null, packagesReceived: 18, lines: [
      { packageId: identity(1).packageId, packageCount: 6 }, { packageId: identity(2).packageId, packageCount: 12 }] });
    expect(data.totals).toEqual({ receipts: 2, packagesReceived: 21, reversedReceipts: 1 });
    expect(evidence.map((ref) => ref.kind)).toEqual(["receipt_line", "receipt_reversal", "receipt_line", "receipt_line", "receipt_line"]);
    expect(evidence.find((ref) => ref.id === `${id(601)}:${identity(2).packageId}`)).toMatchObject({ asOf: "2026-06-01T10:00:00.000Z" });
  });

  it("asks the port only for the receipts in its window", async () => {
    const { calls } = await run();
    expect(calls.map((call) => call.args[1])).toEqual([{ since: "2026-05-16T12:00:00.000Z" }, { since: "2026-05-16T12:00:00.000Z" }]);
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
    // No coverage hint either: whether costs exist, or could be read, is not said to a cost-hidden caller.
    expect(data).not.toHaveProperty("costCoverage");
    expect(JSON.stringify(data)).not.toMatch(/cost|price|amount|currency/i);
    expect(calls.map((call) => call.port)).toEqual(["receiving", "receiving"]);
  });

  it("shows recorded cost components with the right, unsummed, unresolved as null", async () => {
    const { data, evidence, calls } = await run({}, { canSeeCost: true });
    // Four line rows and one reversal are shown, so cost components get the remaining 45 of the 50-row budget.
    expect(calls.find((call) => call.port === "costs")?.args.slice(1)).toEqual([[id(603), id(602), id(601)], 45]);
    expect(data.receipts[2]).toMatchObject({ sourceRef: "INV-1" });
    const byId = new Map(data.receipts.map((row) => [row.receiptId, row]));
    expect(byId.get(id(601))?.costs).toEqual([{ costId: id(701), component: "product", basis: "line_total", amountMinor: "12345", currency: "EUR" }]);
    expect(byId.get(id(602))?.costs).toEqual([expect.objectContaining({ amountMinor: null })]);
    expect(byId.get(id(603))?.costs).toEqual([]);
    expect(data.costCoverage).toBe("complete");
    expect(evidence.filter((ref) => ref.kind === "receipt_cost").map((ref) => ref.id)).toEqual([id(702), id(701)]);
  });

  it("caps receipts at maxRows, marks truncated and drops the period total", async () => {
    // The reversed receipt spends one row on its line and one on its reversal.
    const { data, truncated, evidence } = await run({}, { maxRows: 2 });
    expect(truncated).toBe(true);
    expect(data.receipts.map((row) => row.receiptId)).toEqual([id(603)]);
    expect(evidence).toHaveLength(2);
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

  it("gives a cost-visible caller complete cost coverage for an empty window, without a cost read", async () => {
    const { data, truncated, calls } = await run({ days: 1 }, { canSeeCost: true });
    expect(data).toMatchObject({ receipts: [], costCoverage: "complete" });
    expect(truncated).toBe(false);
    expect(calls.some((call) => call.port === "costs")).toBe(false);
  });

  it("marks truncated when the cost read was cut, and gives no cost list to a receipt read part-way or not at all", async () => {
    // Two of the first receipt's three components fit: a list of two would look like its whole cost.
    const costs = [costRow(1, 1), costRow(2, 1), costRow(3, 1)];
    const two = [receipts[0], receipts[2]];
    const { truncated, data, evidence } = await run({}, { canSeeCost: true, maxRows: 4, data: { costs, receipts: two } });
    expect(truncated).toBe(true);
    const byId = new Map(data.receipts.map((row) => [row.receiptId, row]));
    expect(byId.get(id(601))).not.toHaveProperty("costs");
    expect(byId.get(id(602))).not.toHaveProperty("costs");
    expect(evidence.some((ref) => ref.kind === "receipt_cost")).toBe(false);
    expect(data.costCoverage).toBe("unavailable");
    // The line totals are complete, so they stay.
    expect(data.totals).toEqual({ receipts: 2, packagesReceived: 9, reversedReceipts: 0 });
  });

  it("keeps the cost list of a receipt read in full before the cut, and only that one", async () => {
    const costs = [costRow(1, 1), costRow(2, 2), costRow(3, 2)];
    const two = [receipts[0], receipts[2]];
    const { truncated, data } = await run({}, { canSeeCost: true, maxRows: 4, data: { costs, receipts: two } });
    expect(truncated).toBe(true);
    const byId = new Map(data.receipts.map((row) => [row.receiptId, row]));
    expect(byId.get(id(601))?.costs).toEqual([expect.objectContaining({ costId: id(701) })]);
    expect(byId.get(id(602))).not.toHaveProperty("costs");
    expect(data.costCoverage).toBe("partial");
  });

  it("returns the verified lines when the cost port reports a short page, with costCoverage not complete", async () => {
    // A port that hit a server row cap: two rows read, none of the receipts proven whole.
    const { ports } = fakePorts({ receipts });
    ports.costs = { readCosts: async () => ({ rows: [costRow(1, 1), costRow(2, 2)], truncated: true, completeReceiptIds: [] }) };
    const result = await createReadToolRegistry(ports).run(context({ canSeeCost: true }), "receiving_recent", {});
    const data = result.data as ReceivingRecentOutput;
    expect(result.truncated).toBe(true);
    expect(data.receipts.map((row) => row.receiptId)).toEqual([id(603), id(602), id(601)]);
    expect(data.receipts[2]).toMatchObject({ packagesReceived: 18 });
    for (const receipt of data.receipts) expect(receipt).not.toHaveProperty("costs");
    expect(data.costCoverage).toBe("unavailable");
    expect(data.totals).toEqual({ receipts: 2, packagesReceived: 21, reversedReceipts: 1 });
  });

  it("skips the cost read when lines used the whole budget", async () => {
    const { truncated, data, calls } = await run({}, { canSeeCost: true, maxRows: 4 });
    expect(truncated).toBe(true);
    for (const receipt of data.receipts) expect(receipt).not.toHaveProperty("costs");
    expect(data.costCoverage).toBe("unavailable");
    expect(calls.map((call) => call.port)).toEqual(["receiving", "receiving"]);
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

  it("cites a reversal by its own event at the time it happened, and keeps the receipt date", async () => {
    const { data, evidence } = await run();
    expect(data.receipts[0]).toMatchObject({ receiptId: id(603), receivedAt: "2026-06-12T10:00:00.000Z",
      reversed: true, reversedAt: "2026-06-12T11:00:00.000Z" });
    expect(evidence.find((ref) => ref.kind === "receipt_reversal")).toMatchObject({ id: id(1203), asOf: "2026-06-12T11:00:00.000Z" });
  });

  it("gives the note, who corrected it and what became of the count, and says when that could not be read", async () => {
    const gone = reversed(receiptLine(1, 1, 8, "2026-06-01T10:00:00.000Z"), 1, "2026-06-02T10:00:00.000Z");
    const note = { reason: "Typed eight, six came", by: "receiver" as const, countedPackages: 6, countKept: true };
    const right = receiptLine(2, 1, 8, "2026-06-02T10:00:00.000Z", { correctsReceiptId: id(601), correction: { note: null, carriedPackages: 6 } });
    const known = await run({}, { data: { receipts: [{ ...gone, correction: { note, carriedPackages: null } }, right] } });
    expect(known.data.receipts.find((receipt) => receipt.reversed)?.correction).toEqual(note);
    expect(known.data.receipts.find((receipt) => !receipt.reversed)).toMatchObject({ countCarriedOver: 6 }); expect(known.truncated).toBe(false);
    const unread = await run({}, { data: { receipts: [{ ...gone, correction: "unread" }] } });
    expect(unread.data.receipts[0]).toMatchObject({ correctionUnread: true }); expect(unread.data.receipts[0]).not.toHaveProperty("correction"); expect(unread.truncated).toBe(true);
  });

  it("never shows a typed receipt reference without cost visibility", async () => {
    const priced = [receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z", { sourceRef: "INV-42 — $18 per bottle" })];
    const hidden = await run({}, { data: { receipts: priced } });
    expect(JSON.stringify([hidden.data, hidden.evidence])).not.toMatch(/INV-42|\$18/);
    const shown = await run({}, { canSeeCost: true, data: { receipts: priced } });
    expect(shown.data.receipts[0].sourceRef).toBe("INV-42 — $18 per bottle");
  });

  describe("a correction during the read", () => {
    const original = receiptLine(1, 1, 6, "2026-06-01T10:00:00.000Z");
    const replacement = receiptLine(2, 1, 8, "2026-06-01T10:00:00.000Z", { correctsReceiptId: id(601) });
    const before = [original];
    const after = [reversed(original, 1, "2026-06-02T10:00:00.000Z"), replacement];

    it("reads again when the two reads differ, and counts the replacement only", async () => {
      const { data, calls } = await run({}, { data: { receipts: before, laterReceipts: [after, after, after] } });
      expect(calls.filter((call) => call.port === "receiving")).toHaveLength(4);
      expect(data.totals).toEqual({ receipts: 1, packagesReceived: 8, reversedReceipts: 1 });
    });

    it("refuses as unavailable when the records keep changing", async () => {
      await expect(run({}, { data: { receipts: before, laterReceipts: [after, before, after] } }))
        .rejects.toMatchObject({ code: "unavailable" });
    });

    it("refuses as unavailable when a stable read shows an original still active beside its replacement", async () => {
      const mixed = [original, replacement];
      await expect(run({}, { data: { receipts: mixed } })).rejects.toMatchObject({ code: "unavailable" });
    });
  });

  it("holds the evidence ceiling: 250 lines at maxRows 200 give 200 refs and truncated", async () => {
    const wide = Array.from({ length: 250 }, (_, n) => receiptLine(9, n + 1, 1, "2026-06-14T10:00:00.000Z",
      { packageId: id(20_000 + n) }));
    const { evidence, truncated, data } = await run({}, { maxRows: 200, data: { receipts: wide } });
    expect(evidence).toHaveLength(200);
    expect(truncated).toBe(true);
    expect(data.totals).toBeUndefined();
  });

  it("returns plain JSON only", async () => {
    const { data, evidence } = await run({}, { canSeeCost: true });
    expect(isPlainJson(data) && isPlainJson(evidence)).toBe(true);
    expect(JSON.parse(JSON.stringify({ data, evidence }))).toEqual({ data, evidence });
  });
});

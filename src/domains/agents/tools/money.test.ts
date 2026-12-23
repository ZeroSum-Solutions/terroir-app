import { describe, expect, it } from "vitest";

import { COST_CURRENCY_EXPONENTS } from "@/domains/pilot/receiving/cost";
import { context, costRow, fakePorts, identity, receiptLine } from "./fixtures.test-helper";
import { EXPONENTS, moneyText } from "./money";
import { receivingRecentTool } from "./receiving-recent";

describe("money in evidence", () => {
  it("knows the same currencies as a typed delivery cost", () => {
    expect(EXPONENTS).toEqual(COST_CURRENCY_EXPONENTS);
  });

  it.each([
    ["1250", "USD", "USD 12.50"], ["5", "USD", "USD 0.05"], ["-1250", "EUR", "EUR -12.50"], ["1250", "JPY", "JPY 1250"], ["1250", "KWD", "KWD 1.250"],
    ["9223372036854775807", "USD", "USD 92233720368547758.07"], ["1250", "CHF", "1250 in the smallest unit of CHF"], [null, "USD", "USD, amount not worked out"],
  ])("writes %s %s as %s", (minor, currency, text) => {
    expect(moneyText(minor, currency)).toBe(text);
  });

  it("cites costs in major units, and gives equal deliveries labels of their own", async () => {
    const wine = identity(1), at = "2026-06-14T10:00:00.000Z";
    const other = "abcdef12-0000-4000-8000-000000000602";
    const { ports } = fakePorts({ receipts: [receiptLine(1, 1, 6, at, wine), { ...receiptLine(2, 1, 6, at, wine), receiptId: other }],
      costs: [costRow(1, 1, { basis: "per_package", amountMinor: "1250", currency: "USD" })] });
    const { evidence } = await receivingRecentTool(ports).run(context({ canSeeCost: true }), {});
    const labels = (kind: string) => evidence.filter((ref) => ref.kind === kind).map((ref) => ref.label);
    expect(labels("receipt_cost")[0]).toMatch(/^product for each package: USD 12\.50 · receipt 00000000, cost 00000000$/);
    expect(new Set(labels("receipt_line")).size).toBe(2);
    expect(labels("receipt_line").every((label) => label.startsWith("6 received · 2026-06-14 UTC · "))).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import type { HistoryCost, HistoryLot } from "@/domains/analytics/market/history";
import { latestCosts } from "./margins";

const lot = (receiptLineId: string, receivedAt: string, more: Partial<HistoryLot> = {}) => ({ packageId: "wine", packageVolumeMl: 750, receiptId: `r-${receiptLineId}`, receiptLineId, receivedAt, correctsReceiptId: null, ...more }) as HistoryLot;
const cost = (receiptLineId: string, amountMinor: string, currency = "USD", receiptId = `r-${receiptLineId}`) => ({ receiptLineId, receiptId, amountMinor, currency }) as HistoryCost;
const amount = (lots: HistoryLot[], costs: HistoryCost[], reversed: string[] = []) => {
  const found = latestCosts(lots, costs, reversed).get("wine")?.cost;
  return found && found !== "differs" ? found.amountMinor : found;
};
/** Every order of the lots with every order of the costs. */
const orders = <T,>(items: T[]): T[][] => items.length < 2 ? [items] : items.flatMap((item, index) => orders(items.filter((_, other) => other !== index)).map((rest) => [item, ...rest]));

describe("latestCosts", () => {
  const lots = [lot("a", "2026-10-01T00:00:00.000Z"), lot("b", "2026-11-01T00:00:00.000Z"), lot("c", "2026-12-01T00:00:00.000Z")];

  it("takes the newest delivery that has a cost, whatever the order", () => {
    const costs = [cost("b", "1500"), cost("a", "900")];
    expect(latestCosts(lots, costs, []).get("wine")).toEqual({ receivedAt: "2026-11-01T00:00:00.000Z", cost: { amountMinor: "1500", currency: "USD", packageMl: 750 } });
    for (const one of orders(lots)) for (const other of orders(costs)) expect(amount(one, other)).toBe("1500");
  });

  it("leaves out a delivery that was taken back", () => {
    expect(amount(lots, [cost("b", "1500"), cost("a", "900")], ["r-b"])).toBe("900");
  });

  it("uses the higher cost for one moment, in every order, and gives nothing without a cost", () => {
    const same = [lot("a", "2026-10-01T00:00:00.000Z"), lot("b", "2026-10-01T00:00:00Z")];
    for (const one of orders(same)) for (const other of orders([cost("a", "900"), cost("b", "10000")])) expect(amount(one, other)).toBe("10000");
    expect(latestCosts(lots, [], []).size).toBe(0);
  });

  it("tells two deliveries in one millisecond apart by their microseconds", () => {
    const close = [lot("a", "2026-10-01T00:00:00.123457+00:00"), lot("b", "2026-10-01T00:00:00.123456+00:00")];
    for (const one of orders(close)) for (const other of orders([cost("a", "900"), cost("b", "10000")])) expect(amount(one, other)).toBe("900");
  });

  it("never compares amounts in two currencies at one moment", () => {
    const at = "2026-10-01T00:00:00.000Z", same = [lot("a", at), lot("b", at), lot("c", at)];
    for (const one of orders(same)) for (const other of orders([cost("a", "900"), cost("b", "10000", "JPY"), cost("c", "1000")])) expect(amount(one, other)).toBe("differs");
    // A later delivery settles it.
    expect(amount([...same, lot("d", "2026-10-02T00:00:00.000Z")], [cost("a", "900"), cost("b", "10000", "JPY"), cost("d", "50")])).toBe("50");
  });

  it("dates a correction by the delivery it corrects, so an old invoice does not become the latest cost", () => {
    const fixed = lot("d", "2026-12-20T00:00:00.000Z", { correctsReceiptId: "r-a" });
    const costs = [cost("a", "900"), cost("b", "1500"), cost("d", "950")];
    expect(amount([...lots, fixed], costs, ["r-a"])).toBe("1500");
    expect(latestCosts([...lots, fixed], [cost("a", "900"), cost("d", "950")], ["r-a"]).get("wine")).toMatchObject({ cost: { amountMinor: "950" }, receivedAt: "2026-10-01T00:00:00.000Z" });
  });

  it("refuses records that do not belong together", () => {
    const fixed = lot("d", "2026-12-20T00:00:00.000Z", { correctsReceiptId: "r-a" }), changed = expect.objectContaining({ code: "records_changed" });
    expect(() => latestCosts([...lots, fixed], [], [])).toThrow(changed);
    expect(() => latestCosts(lots, [cost("z", "900")], [])).toThrow(changed);
    expect(() => latestCosts(lots, [cost("a", "900", "USD", "r-b")], [])).toThrow(changed);
    expect(() => latestCosts(lots, [], ["r-z"])).toThrow(changed);
  });
});

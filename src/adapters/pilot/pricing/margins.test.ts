import { describe, expect, it } from "vitest";
import type { HistoryCost, HistoryLot } from "@/domains/analytics/market/history";
import { latestCosts } from "./margins";

const lot = (receiptLineId: string, receivedAt: string, more: Partial<HistoryLot> = {}) => ({ packageId: "wine", packageVolumeMl: 750, receiptId: `r-${receiptLineId}`, receiptLineId, receivedAt, ...more }) as HistoryLot;
const cost = (receiptLineId: string, amountMinor: string, currency = "USD") => ({ receiptLineId, receiptId: `r-${receiptLineId}`, amountMinor, currency }) as HistoryCost;

describe("latestCosts", () => {
  const lots = [lot("a", "2026-10-01T00:00:00.000Z"), lot("b", "2026-11-01T00:00:00.000Z"), lot("c", "2026-12-01T00:00:00.000Z")];

  it("takes the newest delivery that has a cost, whatever the order", () => {
    const costs = [cost("b", "1500"), cost("a", "900")];
    expect(latestCosts(lots, costs, []).get("wine")).toEqual({ amountMinor: "1500", currency: "USD", packageMl: 750, receivedAt: "2026-11-01T00:00:00.000Z" });
    expect(latestCosts([...lots].reverse(), [...costs].reverse(), []).get("wine")?.amountMinor).toBe("1500");
  });

  it("leaves out a delivery that was taken back", () => {
    expect(latestCosts(lots, [cost("b", "1500"), cost("a", "900")], ["r-b"]).get("wine")?.amountMinor).toBe("900");
  });

  it("uses the higher cost for one moment and gives nothing without a cost", () => {
    const same = [lot("a", "2026-10-01T00:00:00.000Z"), lot("b", "2026-10-01T00:00:00.000Z")];
    expect(latestCosts(same, [cost("a", "900"), cost("b", "10000")], []).get("wine")?.amountMinor).toBe("10000");
    expect(latestCosts(same, [cost("b", "10000"), cost("a", "900")], []).get("wine")?.amountMinor).toBe("10000");
    expect(latestCosts(lots, [], []).size).toBe(0);
  });
});

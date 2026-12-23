import { afterEach, describe, expect, it, vi } from "vitest";
import type { CostMovement } from "@/domains/analytics/market/history";
import { costFacts, costSummary, evidenceFacts, lastsNote, lastsWords, moneyWords, onHandWords, whyNotKnown } from "./purchasing-words";
import { END, NONE, point, row } from "./purchasing.fixtures.test-helper";

const fact = (facts: { label: string; value: string }[], label: string) => facts.find((item) => item.label === label)?.value;

describe("stock and days left", () => {
  it("says the figures as they were sent", () => {
    expect(lastsWords(row(1))).toBe("About 12.5 days");
    expect(lastsWords(row(1, { daysOfSupply: { state: "known", days: 1 } }))).toBe("About 1 day");
    expect(lastsWords(row(1, { daysOfSupply: { state: "known", days: 0.1, underOneTenth: true } }))).toBe("Less than 0.1 days");
    expect(lastsWords(row(1, { onHand: NONE, daysOfSupply: { state: "known", days: 0 } }))).toBe("None left");
    expect(onHandWords(row(1))).toBe("1 sealed bottle, 500 ml open");
    expect(onHandWords(row(1, { onHand: { state: "known", ml: 2250, sealedPackages: 3, openMl: 0 } }))).toBe("3 sealed bottles");
    expect(onHandWords(row(1, { onHand: { state: "known", ml: 90, sealedPackages: 0, openMl: 90 } }))).toBe("90 ml open");
    expect(onHandWords(row(1, { onHand: NONE }))).toBe("None");
    expect(whyNotKnown(row(1), 28)).toBeNull();
  });

  it("says that a number is not known, and why", () => {
    const noStock = row(1, { onHand: { state: "unknown" }, daysOfSupply: { state: "stock_unknown" } });
    expect([onHandWords(noStock), lastsWords(noStock)]).toEqual(["Not known", "Not known"]);
    expect(whyNotKnown(noStock, 28)).toContain("Not every bottle of this wine could be accounted for");
    const young = row(1, { averageDaily: null, onHand: { state: "unknown" }, daysOfSupply: { state: "not_enough_history" } });
    expect(lastsWords(young)).toBe("Not known yet");
    expect(whyNotKnown(young, 28)).toMatch(/could be accounted for.*at least 14 days of history/);
    expect(fact(evidenceFacts(young, 28), "Average")).toContain("at least 14 days");
    const idle = row(1, { usageMl: 0, daysOfSupply: { state: "no_usage" } });
    expect(lastsWords(idle)).toBe("No pace to go by");
    expect(whyNotKnown(idle, 7)).toContain("in the last 7 days");
  });
});

describe("lastsNote", () => {
  const over = (overDays: number, more = {}) => row(1, { averageDaily: { ml: 150, overDays }, ...more });
  it("says when days left rests on less than the chosen period, and only beside a figure", () => {
    expect(lastsNote(over(5), 90)).toBe("Based on 5 days, not 90");
    expect(lastsNote(over(1), 7)).toBe("Based on 1 day, not 7");
    expect(lastsNote(over(28), 28)).toBeNull();
    expect(lastsNote(over(5, { onHand: NONE, daysOfSupply: { state: "known", days: 0 } }), 28)).toBeNull();
    expect(lastsNote(over(5, { usageMl: 0, daysOfSupply: { state: "no_usage" } }), 28)).toBeNull();
    expect(lastsNote(row(1, { averageDaily: null, daysOfSupply: { state: "not_enough_history" } }), 28)).toBeNull();
  });
});

describe("times", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("has a capital only at the start", () => {
    vi.useFakeTimers({ now: new Date(END), toFake: ["Date"] });
    const facts = evidenceFacts(row(1, { firstReceivedAt: END }), 28);
    expect(fact(facts, "Period")).toMatch(/^[A-Z].* to today, /);
    expect(fact(facts, "Deliveries")).toMatch(/^2 so far, the first today, /);
    expect(fact(costFacts({ state: "no_comparison", latest: { ...point("1500", 1), receivedAt: END } }), "Latest cost")).toContain("delivered today, ");
  });
});

describe("evidenceFacts", () => {
  it("does not say a wine has been here a whole day when one day is only the shortest period used", () => {
    expect(fact(evidenceFacts(row(1, { averageDaily: { ml: 150, overDays: 1 } }), 28), "Average")).toBe("150 ml a day over 1 day, the shortest period used");
  });

  it("keeps pours, waste, counts, undone entries and deliveries apart", () => {
    const facts = evidenceFacts(row(1, { wasteMl: 60, countAdjustmentMl: -1500, averageDaily: { ml: 466.7, overDays: 6 },
      evidence: { wastes: 1, countAdjustments: 2, undone: 1 } }), 28);
    expect(fact(facts, "Poured")).toBe("2,800 ml in 19 pours");
    expect(fact(facts, "Average")).toBe("466.7 ml a day over 6 days, the time this wine has been here");
    expect(fact(facts, "Wasted")).toBe("60 ml in 1 entry");
    expect(fact(facts, "Changed by counts")).toBe("1,500 ml taken off by 2 count entries");
    expect(fact(facts, "Undone")).toBe("1 entry taken back, not included above");
    expect(fact(facts, "Deliveries")).toMatch(/^2 so far, the first /);
  });

  it("says when nothing happened, when counts cancel out and when every delivery was reversed", () => {
    const facts = evidenceFacts(row(1, { usageMl: 0, firstReceivedAt: null, averageDaily: { ml: 0.1, underOneTenth: true, overDays: 28 },
      evidence: { pours: 0, countAdjustments: 2, receipts: 0 } }), 28);
    expect(fact(facts, "Poured")).toBe("Nothing");
    expect(fact(facts, "Average")).toBe("Less than 0.1 ml a day over 28 days");
    expect(fact(facts, "Wasted")).toBe("Nothing");
    expect(fact(facts, "Changed by counts")).toBe("No change overall, from 2 count entries");
    expect(fact(facts, "Undone")).toBeUndefined();
    expect(fact(facts, "Deliveries")).toBe("None that still count. Each one was reversed.");
    expect(fact(evidenceFacts(row(1), 28), "Changed by counts")).toBe("None");
  });
});

describe("cost", () => {
  it("keeps every digit, uses the currency's own decimals and does not guess them", () => {
    expect(moneyWords("9007199254740993", "USD")).toBe("USD 90071992547409.93");
    expect(moneyWords("5", "EUR")).toBe("EUR 0.05");
    expect(moneyWords("1500", "JPY")).toBe("JPY 1500");
    expect(moneyWords("1500", "KWD")).toBe("KWD 1.500");
    expect(moneyWords("1500", "CHF")).toBe("an amount in CHF that can’t be shown here");
  });

  const compared = (changeMinor: string, changePercent: string | null): CostMovement =>
    ({ state: "compared", latest: point("1650", 1), previous: point("1500", 2), changeMinor, changePercent });
  it.each([
    ["150", "10.0", "Up USD 1.50 (10.0%)"], ["-150", "-9.1", "Down USD 1.50 (9.1%)"], ["0", "0.0", "Same as the last recorded cost before it"],
    ["1", "0.0", "Up USD 0.01 (less than 0.1%)"], ["1650", null, "Up USD 16.50"],
  ])("a change of %s at %s reads %s", (minor, percent, words) => {
    expect(costSummary(compared(minor, percent)).change).toBe(words);
  });

  it("says why there is no cost, no comparison or no percentage", () => {
    expect(costSummary({ state: "no_cost" })).toEqual({ latest: "Not recorded", change: null });
    expect(costFacts({ state: "no_cost" })[0].value).toContain("No delivery of this wine has a cost");
    expect(fact(costFacts({ state: "no_comparison", latest: point("1500", 1) }), "Change")).toContain("Only one delivery has a cost");
    expect(costSummary({ state: "currency_mismatch", latest: point("1500", 1, "EUR"), previous: point("1500", 2) }))
      .toEqual({ latest: "EUR 15.00", change: "Different currency from the cost before" });
    expect(fact(costFacts({ state: "currency_mismatch", latest: point("1500", 1, "EUR"), previous: point("1500", 2) }), "Change")).toContain("different currencies");
    expect(fact(costFacts(compared("1650", null)), "Change")).toContain("the cost before was zero");
  });
});

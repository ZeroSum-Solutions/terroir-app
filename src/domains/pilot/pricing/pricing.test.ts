import { describe, expect, it } from "vitest";
import { priceSeriesSchema, setPricesRequestSchema } from "./contract";
import { compareByLowestMargin, marginLine, marginOf, roundedMargin, type Margin } from "./margin";
import { formatMinor, minorDigits, parsePrice, priceProblemWords, type PriceCurrency } from "./money";
import { pricesInEffect, priceWords, servingWords, venueTime } from "./words";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const known = (margin: Margin) => {
  if (margin.state !== "known") throw new Error(margin.reason);
  return margin;
};

describe("a typed price", () => {
  it.each<[string, PriceCurrency, string]>([
    ["12", "USD", "1200"], ["12.5", "USD", "1250"], ["12.50", "EUR", "1250"], ["12,50", "EUR", "1250"], [" 12,5 ", "EUR", "1250"], ["0.01", "USD", "1"],
    ["1200", "JPY", "1200"], ["1.250", "KWD", "1250"], ["1.2", "KWD", "1200"], ["1,25", "KWD", "1250"], ["9999999999.99", "USD", "999999999999"], ["0012", "USD", "1200"],
  ])("reads %s in %s as %s minor units", (typed, currency, amountMinor) => {
    expect(parsePrice(typed, currency)).toEqual({ kind: "price", amountMinor });
  });

  it.each<[string, PriceCurrency, string]>([
    ["-5", "USD", "not_a_price"], ["+5", "USD", "not_a_price"], ["1e3", "USD", "not_a_price"], ["12 50", "USD", "not_a_price"], ["$12", "USD", "not_a_price"],
    [".50", "USD", "not_a_price"], ["12.", "USD", "not_a_price"], ["1,250.00", "USD", "not_a_price"], ["12.505", "USD", "too_many_decimals"], ["1,250", "USD", "too_many_decimals"],
    ["12.5", "JPY", "too_many_decimals"], ["1,250", "JPY", "too_many_decimals"], ["1,250", "KWD", "ambiguous"], ["1.2505", "KWD", "too_many_decimals"],
    ["0", "USD", "zero"], ["0.00", "USD", "zero"], ["10000000000.00", "USD", "too_large"], ["9".repeat(24), "USD", "too_large"], ["9".repeat(25), "USD", "not_a_price"], ["١٢", "USD", "not_a_price"],
  ])("refuses %s in %s: %s", (typed, currency, problem) => {
    const parsed = parsePrice(typed, currency);
    expect(parsed).toEqual({ kind: "problem", problem });
    if (parsed.kind === "problem") expect(priceProblemWords(parsed.problem, currency)).toMatch(/\.$/);
  });

  it("keeps an empty box apart from zero", () => expect(parsePrice("  ", "USD")).toEqual({ kind: "empty" }));

  it("prints minor units with the currency's own decimals, and reads them back", () => {
    expect([formatMinor("1250", "USD"), formatMinor("5", "USD"), formatMinor("1200", "JPY"), formatMinor("1250", "KWD")]).toEqual(["USD 12.50", "USD 0.05", "JPY 1200", "KWD 1.250"]);
    expect(minorDigits(BigInt(-5), "USD")).toBe("-0.05");
    for (const currency of ["USD", "JPY", "KWD"] as const) for (const amount of ["1", "999", "1000", "123456789012"]) {
      expect(parsePrice(minorDigits(BigInt(amount), currency), currency)).toEqual({ kind: "price", amountMinor: amount });
    }
  });
});

describe("margin on list price", () => {
  const price = (amountMinor: string, more = {}) => ({ amountMinor, currency: "USD", taxBasis: "before_tax" as const, ...more });
  const cost = (amountMinor: string, more = {}) => ({ amountMinor, currency: "USD", packageMl: 750, ...more });

  it("works out a 750 ml bottle and a 150 ml glass", () => {
    expect(roundedMargin(known(marginOf(price("5000"), null, cost("1500"))))).toEqual({ profitMinor: "3500", marginPercent: "70.0%", costPercent: "30.0%" });
    expect(roundedMargin(known(marginOf(price("1200"), 150, cost("1500"))))).toEqual({ profitMinor: "900", marginPercent: "75.0%", costPercent: "25.0%" });
  });

  it("stays exact when the glass does not divide the bottle, and rounds once", () => {
    // 1000 × 125 / 750 = 166.66…, so 1000 − 166.66… = 833.33…
    const margin = known(marginOf(price("1000"), 125, cost("1000")));
    expect(margin.profit * BigInt(3)).toBe(BigInt(2500) * margin.parts);
    expect(roundedMargin(margin)).toEqual({ profitMinor: "833", marginPercent: "83.3%", costPercent: "16.7%" });
  });

  it("shows a loss as a loss", () => {
    const words = roundedMargin(known(marginOf(price("1000"), null, cost("1500"))));
    expect(words).toEqual({ profitMinor: "-500", marginPercent: "-50.0%", costPercent: "150.0%" });
    expect(marginLine(words, "USD")).toBe("USD -5.00, -50.0% of the price");
  });

  it("keeps amounts past the safe range of a number exact", () => {
    expect(known(marginOf(price("999999999999"), 10, cost("999999999999", { packageMl: 15000 }))).profit).toBe(BigInt("999999999999") * BigInt(14990));
  });

  it("says why there is no margin and never guesses", () => {
    expect([marginOf(null, null, cost("1")), marginOf(price("0"), null, cost("1")), marginOf(price("100"), null, null), marginOf(price("100"), null, cost("1", { currency: "EUR" })),
      marginOf(price("100", { taxBasis: "includes_tax" }), null, cost("1")), marginOf(price("100"), 800, cost("1"))].map((item) => item.state === "unavailable" && item.reason))
      .toEqual(["no_price", "no_price", "no_cost", "currency_mismatch", "tax_included", "invalid_size"]);
  });

  it("sorts the lowest margin first and unknown ones last", () => {
    const low = marginOf(price("1000"), null, cost("900")), high = marginOf(price("1000"), null, cost("100")), none = marginOf(price("1000"), null, null);
    expect([none, high, low].sort(compareByLowestMargin)).toEqual([low, high, none]);
  });
});

describe("price contract and words", () => {
  const version = { priceId: id(9), amountMinor: "1250", currency: "USD" as const, taxBasis: "includes_tax" as const, from: "2026-12-01T12:00:00.000Z" };
  const series = { packageId: id(1), serving: "glass" as const, pourMl: 150, newestPriceId: null, current: version, next: null };

  it("accepts a glass only with a size, and an amount only with its currency and tax basis", () => {
    expect(priceSeriesSchema.safeParse(series).success).toBe(true);
    expect(priceSeriesSchema.safeParse({ ...series, pourMl: null }).success).toBe(false);
    expect(priceSeriesSchema.safeParse({ ...series, serving: "bottle" }).success).toBe(false);
    expect(priceSeriesSchema.safeParse({ ...series, current: { ...version, currency: null } }).success).toBe(false);
    expect(priceSeriesSchema.safeParse({ ...series, current: { ...version, amountMinor: "0" } }).success).toBe(false);
  });

  it("refuses a number as an amount, a zero and an unknown field in a save", () => {
    const line = { approvalId: id(2), serving: "bottle", pourMl: null, expectedPriceId: null, amountMinor: "1250", taxBasis: "before_tax", startsAt: null };
    const request = (more: object) => ({ requestKey: id(3), businessId: id(4), venueId: id(5), currency: "USD", lines: [{ ...line, ...more }] });
    expect(setPricesRequestSchema.safeParse(request({})).success).toBe(true);
    for (const bad of [{ amountMinor: 1250 }, { amountMinor: "0" }, { amountMinor: "-1" }, { taxBasis: null }, { cost: "1" }, { startsAt: "2026-12-24" }]) expect(setPricesRequestSchema.safeParse(request(bad)).success).toBe(false);
  });

  it("says no price yet when there is none, and not sold when it ended", () => {
    expect(priceWords(null)).toBe("No price yet");
    expect(priceWords({ ...version, amountMinor: null, currency: null, taxBasis: null })).toBe("Not sold this way");
    expect(pricesInEffect([series], id(1))).toEqual([{ serving: "Glass 150 ml", price: "USD 12.50", tax: "tax included" }]);
    expect(pricesInEffect([series], id(2))).toEqual([]);
    expect(servingWords({ serving: "bottle", pourMl: null })).toBe("Bottle");
  });

  it("shows a moment at the venue's own time", () => {
    expect(venueTime("2026-12-01T23:30:00.000Z", "Europe/Paris")).toContain("2 Dec 2026");
    expect(venueTime("2026-12-01T23:30:00.000Z", null)).toMatch(/1 Dec 2026.*UTC$/);
  });
});

import { describe, expect, it } from "vitest";
import type { PriceSeries } from "@/domains/pilot/pricing/contract";
import { fieldFor, fieldsFor, pourProblem, rebase, reviewPrices, sharedTaxBasis, type PriceField, type PricedWine } from "./price-form";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const wine: PricedWine = { packageId: id(1), approvalId: id(2), producer: "Domaine Test", wine: "Rouge", vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750 };
const series = (pourMl: number | null, amountMinor: string | null, priceId = id(10 + (pourMl ?? 0)), next: PriceSeries["next"] = null): PriceSeries => ({
  packageId: id(1), serving: pourMl === null ? "bottle" : "glass", pourMl, newestPriceId: next?.priceId ?? priceId, next,
  current: { priceId, amountMinor, currency: amountMinor ? "USD" : null, taxBasis: amountMinor ? "before_tax" : null, from: "2026-12-01T00:00:00.000Z" },
});
const now = { currency: "USD" as const, taxBasis: "before_tax" as const, startsAt: null };
const typing = (fields: PriceField[], pourMl: number | null, change: Partial<PriceField>) => fields.map((field) => field.pourMl === pourMl ? { ...field, ...change } : field);

describe("price form", () => {
  it("starts from the prices in effect and sends only what differs", () => {
    const fields = fieldsFor([wine], [series(150, "1200"), series(null, "5000")]);
    expect(fields.map((field) => [field.pourMl, field.typed])).toEqual([[null, "50.00"], [150, "12.00"]]);
    expect(reviewPrices(fields, now).lines).toEqual([]);
    const review = reviewPrices(typing(fields, 150, { typed: "12,50" }), now);
    expect(review.lines).toEqual([{ approvalId: id(2), serving: "glass", pourMl: 150, expectedPriceId: id(160), amountMinor: "1250", taxBasis: "before_tax", startsAt: null }]);
    expect(review.changes[0]).toMatchObject({ label: "Glass 150 ml", before: "USD 12.00 before tax", after: "USD 12.50 before tax" });
  });

  it("treats an emptied box as not sold this way, and an empty new box as nothing", () => {
    const fields = [...fieldsFor([wine], [series(null, "5000")]), fieldFor(wine, { serving: "glass", pourMl: 90 })];
    const review = reviewPrices(typing(fields, null, { typed: "" }), now);
    expect(review.lines).toHaveLength(1);
    expect(review.lines[0]).toMatchObject({ serving: "bottle", amountMinor: null, taxBasis: null, expectedPriceId: id(10) });
    expect(review.changes[0].after).toBe("Not sold this way");
  });

  it("asks for the tax basis instead of assuming one", () => {
    const fields = typing(fieldsFor([wine], []), null, { typed: "50" });
    expect(sharedTaxBasis([])).toBe("");
    expect(reviewPrices(fields, { ...now, taxBasis: "" })).toMatchObject({ needsTax: true, lines: [] });
    expect(sharedTaxBasis([series(null, "5000")])).toBe("before_tax");
  });

  it("reports a price it can't read and sends no line for it", () => {
    const review = reviewPrices(typing(fieldsFor([wine], []), null, { typed: "0" }), now);
    expect([...review.problems.values()]).toEqual(["A price can't be zero. Leave it empty if you don't sell it this way."]);
    expect(review.lines).toEqual([]);
  });

  it("cancels a planned change by saving today's price against the planned row", () => {
    const planned = { priceId: id(99), amountMinor: "6000", currency: "USD" as const, taxBasis: "before_tax" as const, from: "2027-01-01T00:00:00.000Z" };
    const fields = typing(fieldsFor([wine], [series(null, "5000", id(10), planned)]), null, { cancelPlanned: true });
    const review = reviewPrices(fields, now);
    expect(review.lines[0]).toMatchObject({ expectedPriceId: id(99), amountMinor: "5000", startsAt: null });
    expect(review.changes[0].after).toContain("the planned change is cancelled");
    expect(reviewPrices(fields, { ...now, startsAt: "2027-02-01T08:00" })).toMatchObject({ lines: [], problems: new Map([[fields[0].key, expect.stringContaining("on its own first")]]) });
  });

  it("keeps typing after a refusal, shows the current price and names the new version", () => {
    const fields = typing(fieldsFor([wine], [series(null, "5000"), series(150, "1200")]), null, { typed: "55" });
    const moved = rebase(fields, [series(null, "5200", id(77)), series(150, "1300", id(78))]);
    expect(moved.map((field) => [field.typed, field.moved, field.newestPriceId])).toEqual([["55", true, id(77)], ["13.00", true, id(78)]]);
    expect(reviewPrices(moved, now).lines).toMatchObject([{ amountMinor: "5500", expectedPriceId: id(77) }]);
    expect(rebase(fields, [series(null, "5000"), series(150, "1200")])).toEqual(fields);
  });

  it("offers the replaced wine's prices, but the wine's own price wins and a glass must fit", () => {
    const half: PricedWine = { ...wine, volumeMl: 375 };
    const offers = [series(null, "5000"), series(150, "1200"), series(500, "3000")].map((item) => ({ ...item, packageId: id(5) }));
    const fields = fieldsFor([half], [series(150, "900", id(30))], offers);
    expect(fields.map((field) => [field.pourMl, field.typed, field.offered, field.newestPriceId])).toEqual([[null, "50.00", true, null], [150, "9.00", false, id(30)]]);
    expect(reviewPrices(fields, now).lines).toMatchObject([{ serving: "bottle", amountMinor: "5000", expectedPriceId: null }]);
  });

  it("checks a new glass size", () => {
    const fields = fieldsFor([wine], [series(150, "1200")]);
    expect(pourProblem("90 ml", wine, fields)).toEqual({ pourMl: 90 });
    for (const bad of ["150", "5", "2500", "800", "1.5", ""]) expect(pourProblem(bad, wine, fields)).toHaveProperty("problem");
  });
});

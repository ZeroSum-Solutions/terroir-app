import { describe, expect, it } from "vitest";
import type { PriceSeries } from "@/domains/pilot/pricing/contract";
import { fieldFor, fieldsFor, pourProblem, rebase, reviewPrices, startProblem, type PriceField, type PricedWine } from "./price-form";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const wine: PricedWine = { packageId: id(1), approvalId: id(2), producer: "Domaine Test", wine: "Rouge", vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750 };
const series = (pourMl: number | null, amountMinor: string | null, priceId = id(10 + (pourMl ?? 0)), next: PriceSeries["next"] = null): PriceSeries => ({
  packageId: id(1), serving: pourMl === null ? "bottle" : "glass", pourMl, newestPriceId: next?.priceId ?? priceId, next,
  current: { priceId, amountMinor, currency: amountMinor ? "USD" : null, taxBasis: amountMinor ? "before_tax" : null, from: "2026-12-01T00:00:00.000Z" },
});
const now = { currency: "USD" as const, timeZone: "Europe/Paris", startsAt: null };
const typing = (fields: PriceField[], pourMl: number | null, change: Partial<PriceField>) => fields.map((field) => field.pourMl === pourMl ? { ...field, ...change } : field);

describe("price form", () => {
  it("starts from the prices in effect and sends only what differs", () => {
    const fields = fieldsFor([wine], [series(150, "1200"), series(null, "5000")]);
    expect(fields.map((field) => [field.pourMl, field.typed])).toEqual([[null, "50.00"], [150, "12.00"]]);
    expect(reviewPrices(fields, now).lines).toEqual([]);
    const review = reviewPrices(typing(fields, 150, { typed: "12,50" }), now);
    expect(review.lines).toEqual([{ approvalId: id(2), serving: "glass", pourMl: 150, expectedPriceId: id(160), expectedCurrentPriceId: id(160), amountMinor: "1250", taxBasis: "before_tax", startsAt: null }]);
    expect(review.packageIds).toEqual([id(1)]);
    expect(review.changes[0]).toMatchObject({ label: "Glass 150 ml", before: "USD 12.00 before tax", after: "USD 12.50 before tax" });
  });

  it("treats an emptied box as not sold this way, and an empty new box as nothing", () => {
    const fields = [...fieldsFor([wine], [series(null, "5000")]), fieldFor(wine, { serving: "glass", pourMl: 90 })];
    const review = reviewPrices(typing(fields, null, { typed: "" }), now);
    expect(review.lines).toHaveLength(1);
    expect(review.lines[0]).toMatchObject({ serving: "bottle", amountMinor: null, taxBasis: null, expectedPriceId: id(10) });
    expect(review.changes[0].after).toBe("Not sold this way");
  });

  it("asks for a price's tax setting instead of assuming one", () => {
    const fields = typing(fieldsFor([wine], []), null, { typed: "50" });
    expect(fields[0].taxBasis).toBe("");
    expect(reviewPrices(fields, now)).toMatchObject({ lines: [], problems: new Map([[fields[0].key, "Say whether this price includes tax."]]) });
  });

  it("changes one price's tax setting and leaves every other price alone", () => {
    const glass = { ...series(150, "1200"), current: { ...series(150, "1200").current!, taxBasis: "includes_tax" as const } };
    const fields = fieldsFor([wine], [series(null, "5000"), glass]);
    expect(fields.map((field) => field.taxBasis)).toEqual(["before_tax", "includes_tax"]);
    const review = reviewPrices(typing(fields, null, { taxBasis: "includes_tax" }), now);
    expect(review.lines).toMatchObject([{ serving: "bottle", amountMinor: "5000", taxBasis: "includes_tax" }]);
    expect(reviewPrices(typing(fields, 150, { typed: "13" }), now).lines).toMatchObject([{ pourMl: 150, taxBasis: "includes_tax" }]);
  });

  it("reports a price it can't read and sends no line for it", () => {
    const review = reviewPrices(typing(fieldsFor([wine], []), null, { typed: "0" }), now);
    expect([...review.problems.values()]).toEqual(["A price can't be zero. Leave it empty if you don't sell it this way."]);
    expect(review.lines).toEqual([]);
  });

  const planned = { priceId: id(99), amountMinor: "6000", currency: "USD" as const, taxBasis: "includes_tax" as const, from: "2027-01-01T00:00:00.000Z" };

  it("cancels a planned change by saving today's price from now, whatever start the others have", () => {
    const fields = typing(fieldsFor([wine], [series(null, "5000", id(10), planned)]), null, { cancelPlanned: true });
    for (const startsAt of [null, "2027-02-01T08:00"]) {
      const review = reviewPrices(fields, { ...now, startsAt });
      expect(review.lines).toMatchObject([{ expectedPriceId: id(99), expectedCurrentPriceId: id(10), amountMinor: "5000", startsAt: null }]);
      expect(review.changes[0].planned).toMatch(/^The change planned for 1 Jan 2027.*, USD 60\.00 tax included, is cancelled\.$/);
    }
  });

  it("names the planned change that a new one replaces, and says when there are more", () => {
    const later = { ...now, startsAt: "2027-02-01T08:00" };
    const one = typing(fieldsFor([wine], [series(null, "5000", id(10), planned)]), null, { typed: "70" });
    expect(reviewPrices(one, later).changes[0].planned).toMatch(/USD 60\.00 tax included, is replaced by this one\.$/);
    const several = typing(fieldsFor([wine], [{ ...series(null, "5000", id(10), planned), newestPriceId: id(98) }]), null, { typed: "70" });
    expect(reviewPrices(several, later)).toMatchObject({ lines: [{ expectedPriceId: id(98) }], changes: [{ planned: expect.stringContaining("So is every other change planned for this price.") }] });
    expect(reviewPrices(typing(fieldsFor([wine], [series(null, "5000")]), null, { typed: "70" }), later).changes[0].planned).toBeNull();
  });

  it("refuses a start in an hour that happens twice or never", () => {
    expect(startProblem("2026-10-25T02:30", "Europe/Paris")).toContain("happens twice");
    expect(startProblem("2026-03-29T02:30", "Europe/Paris")).toContain("choose another hour");
    expect(startProblem("", "Europe/Paris")).toBe("Choose when the new prices start.");
    expect(startProblem("2026-10-25T03:30", "Europe/Paris")).toBeNull();
  });

  it("gives another package no whole-package box, unless it already has such a price to end", () => {
    const keg: PricedWine = { ...wine, packageKind: "keg", volumeMl: 20000 };
    expect(fieldsFor([keg], [])).toEqual([]);
    const fields = fieldsFor([keg], [series(null, "5000")]);
    expect(reviewPrices(typing(fields, null, { typed: "60" }), now)).toMatchObject({ lines: [], problems: new Map([[fields[0].key, expect.stringContaining("Only a bottle")]]) });
    expect(reviewPrices(typing(fields, null, { typed: "" }), now)).toMatchObject({ lines: [{ amountMinor: null }], changes: [{ label: "Keg" }] });
  });

  it("keeps typing after a refusal, shows the current price and names the new version", () => {
    const fields = typing(fieldsFor([wine], [series(null, "5000"), series(150, "1200")]), null, { typed: "55" });
    const moved = rebase(fields, [series(null, "5200", id(77)), series(150, "1300", id(78))]);
    expect(moved.map((field) => [field.typed, field.moved, field.newestPriceId])).toEqual([["55", "saved", id(77)], ["13.00", "saved", id(78)]]);
    expect(reviewPrices(moved, now).lines).toMatchObject([{ amountMinor: "5500", expectedPriceId: id(77) }]);
    expect(rebase(fields, [series(null, "5000"), series(150, "1200")])).toEqual(fields);
  });

  it("notices a planned price that started, although nobody saved anything", () => {
    const before = fieldsFor([wine], [series(null, "5000", id(10), planned)]);
    const started = { ...series(null, "6000", id(99)), current: { ...planned } };
    const [moved] = rebase(typing(before, null, { typed: "55" }), [started]);
    expect(moved).toMatchObject({ moved: "started", typed: "55", newestPriceId: id(99), next: null });
    expect(reviewPrices([moved], now).lines).toMatchObject([{ expectedPriceId: id(99), expectedCurrentPriceId: id(99) }]);
    expect(rebase(before, [started])[0]).toMatchObject({ typed: "60.00", taxBasis: "includes_tax" });
    expect(rebase(before, [{ ...series(null, "5000"), newestPriceId: id(99) }])[0]).toMatchObject({ moved: "started", next: null });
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

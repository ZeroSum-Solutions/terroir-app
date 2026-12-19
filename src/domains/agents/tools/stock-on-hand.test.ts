import { describe, expect, it } from "vitest";

import { createReadToolRegistry, ToolRefusal, type EvidenceRef } from "./index";
import type { StockOnHandOutput } from "./stock-on-hand";
import { bottle, context, fakePorts, id, identity, isPlainJson, lot, OBSERVED, OTHER_VENUE, type FakeData } from "./fixtures.test-helper";

const run = async (stock: FakeData["stock"], input: object = {}, maxRows = 50) => {
  const result = await createReadToolRegistry(fakePorts({ stock }).ports).run(context({ maxRows }), "stock_on_hand", input);
  return { ...result, data: result.data as StockOnHandOutput };
};

/** Every group's numbers trace to evidence the result carries, and nothing else. */
function expectCited(data: StockOnHandOutput, evidence: EvidenceRef[]) {
  const ids = new Set(evidence.map((ref) => `${ref.kind}:${ref.id}`));
  for (const group of data.groups) {
    expect(group.evidenceIds.length).toBeGreaterThan(0);
    for (const ref of group.evidenceIds) expect(ids.has(ref)).toBe(true);
  }
  expect(evidence.length).toBe(data.groups.reduce((sum, group) => sum + group.evidenceIds.length, 0));
}

describe("stock_on_hand", () => {
  it("counts sealed packages plus open bottles, never sealed bottles twice, never closed ones", async () => {
    const wine = identity(1);
    const { data, evidence, truncated } = await run({
      lots: [lot(1, 1, 6, wine), lot(2, 1, 2, wine)],
      bottles: [
        bottle(1, 1, 1, "sealed", 750, wine), bottle(2, 1, 1, "sealed", 750, wine),
        bottle(3, 1, 1, "open", 400, wine), bottle(4, 2, 1, "open", 100, wine), bottle(5, 1, 1, "closed", 0, wine),
      ],
    });
    expect(truncated).toBe(false);
    expect(data.groups).toHaveLength(1);
    expect(data.groups[0]).toMatchObject({ packageId: wine.packageId, place: "Rack 1", sealedPackages: 8, openBottles: 2, openRemainingMl: 500 });
    expect(data.totalsAtActivePlaces).toEqual({ sealedPackages: 8, openBottles: 2, openRemainingMl: 500, groups: 1 });
    expect(data.asOf).toBe(OBSERVED);
    expectCited(data, evidence);
    expect(evidence.map((ref) => ref.kind).sort()).toEqual(["bottle", "bottle", "stock_lot", "stock_lot"]);
  });

  it("separates places and packages, and filters by package or wine", async () => {
    const red = identity(1), magnum = identity(1, { packageId: identity(9).packageId, volumeMl: 1500 }), white = identity(2);
    const stock = { lots: [lot(1, 1, 3, red), lot(2, 2, 4, red), lot(3, 1, 1, magnum), lot(4, 1, 5, white)] };
    expect((await run(stock)).data.groups).toHaveLength(4);
    const byPackage = await run(stock, { packageId: red.packageId });
    expect(byPackage.data.groups.map((group) => group.coverage === "complete" && group.sealedPackages)).toEqual([3, 4]);
    const byWine = await run(stock, { wineId: red.wineId });
    expect(byWine.data.totalsAtActivePlaces?.sealedPackages).toBe(8);
    expectCited(byWine.data, byWine.evidence);
  });

  it("scopes every answer to active places, an empty one included: never a bare none on hand", async () => {
    const empty = await run({ lots: [], bottles: [] });
    expect(empty.data).toEqual({ asOf: OBSERVED, coverageScope: "active_places", groups: [] });
    const some = await run({ lots: [lot(1, 1, 3)] });
    expect(some.data).toMatchObject({ coverageScope: "active_places", totalsAtActivePlaces: { sealedPackages: 3 } });
    expect(some.data).not.toHaveProperty("totals");
  });

  it("skips zero balances: they support no number", async () => {
    const { data, evidence } = await run({ lots: [lot(1, 1, 0), lot(2, 1, 2)] });
    expect(data.groups[0]).toMatchObject({ coverage: "complete", sealedPackages: 2 });
    expect(evidence).toHaveLength(1);
  });

  it("caps whole groups at maxRows, marks truncated and omits the partial total", async () => {
    const lots = Array.from({ length: 5 }, (_, n) => lot(n + 1, n + 1, 2, identity(n + 1)));
    const { data, evidence, truncated } = await run({ lots }, {}, 3);
    expect(truncated).toBe(true);
    expect(data.groups).toHaveLength(3);
    expect(data.totalsAtActivePlaces).toBeUndefined();
    expectCited(data, evidence);
  });

  it("refuses a read that mixes two moments instead of clamping", async () => {
    await expect(run({ lots: [lot(1, 1, 1)], bottles: [bottle(1, 9, 1, "open", 300)] }))
      .rejects.toMatchObject({ code: "stock_changed" });
    await expect(run({ lots: [lot(1, 1, 1)], bottles: [bottle(1, 1, 1, "sealed", 750), bottle(2, 1, 1, "sealed", 750)] }))
      .rejects.toMatchObject({ code: "stock_changed" });
  });

  it("refuses a foreign row a port hands back", async () => {
    const foreign = lot(1, 1, 3, identity(1), { venueId: OTHER_VENUE });
    const error = await run({ lots: [foreign] }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ToolRefusal);
    expect(error).toMatchObject({ code: "scope_mismatch" });
  });

  it("answers no stock with an empty list, not a refusal", async () => {
    const cases: [FakeData["stock"], object][] = [[{}, {}], [{ lots: [lot(1, 1, 3)] }, { packageId: identity(7).packageId }], [{ lots: [lot(1, 1, 0)] }, {}]];
    for (const [stock, input] of cases) {
      const { data, evidence, truncated } = await run(stock, input);
      expect(data.groups).toEqual([]);
      expect(data.totalsAtActivePlaces).toBeUndefined();
      expect(evidence).toEqual([]);
      expect(truncated).toBe(false);
    }
  });

  it("never names cost", async () => {
    const { data } = await run({ lots: [lot(1, 1, 3)] });
    expect(JSON.stringify(data)).not.toMatch(/cost|price|amount|currency/i);
  });

  it("returns plain JSON only", async () => {
    const { data, evidence } = await run({ lots: [lot(1, 1, 3)], bottles: [bottle(1, 1, 1, "open", 200)] });
    expect(isPlainJson(data) && isPlainJson(evidence)).toBe(true);
    expect(JSON.parse(JSON.stringify({ data, evidence }))).toEqual({ data, evidence });
  });

  describe("evidence ceiling (200 refs per result)", () => {
    /** `n` one-package lots of one package at one place: one group needing `n` refs. */
    const lotsOf = (n: number, wine = identity(1), place = 1, first = 1) =>
      Array.from({ length: n }, (_, i) => lot(first + i, place, 1, wine, { lotId: id(10_000 + first + i) }));

    it.each([199, 200])("shows a group of %i refs whole, with totals", async (n) => {
      const { data, evidence, truncated } = await run({ lots: lotsOf(n) }, {}, 200);
      expect(truncated).toBe(false);
      expect(evidence).toHaveLength(n);
      expect(data.groups[0]).toMatchObject({ sealedPackages: n });
      expect(data.groups[0].coverage).toBe("complete");
      expect(data.totalsAtActivePlaces).toEqual({ sealedPackages: n, openBottles: 0, openRemainingMl: 0, groups: 1 });
      expectCited(data, evidence);
    });

    it.each([200, 1])("shows a 201-ref group as partial, with lower bounds over its 200 cited records only (maxRows %i)", async (maxRows) => {
      const { data, evidence, truncated } = await run({ lots: lotsOf(201) }, {}, maxRows);
      expect(truncated).toBe(true);
      expect(evidence).toHaveLength(200);
      expect(data.groups).toHaveLength(1);
      expect(data.groups[0]).toMatchObject({ coverage: "partial", sealedPackagesAtLeast: 200,
        reason: "More records exist than this answer can cite." });
      expect(data.totalsAtActivePlaces).toBeUndefined();
      expectCited(data, evidence);
    });

    it("never shows a cut mixed sealed and open group as the amount on hand: named lower bounds and a reason only", async () => {
      const wine = identity(1);
      // 200 one-package lots and one open bottle of 450 ml, all of one package at one place: 201 records.
      const open = bottle(1, 1, 1, "open", 450, wine, { lotId: id(10_001) });
      const { data, evidence, truncated } = await run({ lots: lotsOf(200, wine), bottles: [open] }, {}, 200);
      expect(truncated).toBe(true);
      expect(evidence).toHaveLength(200);
      const [group] = data.groups;
      expect(group).toMatchObject({ coverage: "partial", sealedPackagesAtLeast: 200, reason: "More records exist than this answer can cite." });
      for (const key of ["sealedPackages", "openBottles", "openRemainingMl", "openBottlesAtLeast", "openRemainingMlAtLeast"]) {
        expect(group).not.toHaveProperty(key);
      }
      expect(data.totalsAtActivePlaces).toBeUndefined();
      expectCited(data, evidence);
    });

    it("takes whole groups while their refs fit and drops the rest, without totals", async () => {
      const lots = [...lotsOf(150, identity(1)), ...lotsOf(51, identity(2), 1, 500)];
      const { data, evidence, truncated } = await run({ lots }, {}, 200);
      expect(truncated).toBe(true);
      expect(data.groups).toHaveLength(1);
      expect(data.groups[0]).toMatchObject({ sealedPackages: 150 });
      expect(data.groups[0].coverage).toBe("complete");
      expect(evidence).toHaveLength(150);
      expect(data.totalsAtActivePlaces).toBeUndefined();
    });
  });
});

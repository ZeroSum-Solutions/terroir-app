import { describe, expect, it } from "vitest";
import { countPurchasingFilters, filterIndexedRows, groupRows, indexPurchasingRows, isCostUp, searchRows } from "./purchasing-order";
import { NONE, point, row } from "./purchasing.fixtures.test-helper";

const known = (days: number, underOneTenth?: true) => ({ state: "known" as const, days, ...(underOneTenth ? { underOneTenth } : {}) });
const order = (rows: ReturnType<typeof row>[]) => groupRows(rows).map(({ group, rows: inside }) => [group, inside.map((item) => item.wineName)]);

describe("groupRows", () => {
  it("puts poured wines with nothing left first, then fewest days, then the wines with no figure in their own groups", () => {
    const input = [
      row(1, { usageMl: 0, daysOfSupply: { state: "no_usage" } }),
      row(2, { averageDaily: null, daysOfSupply: { state: "not_enough_history" } }),
      row(3, { onHand: { state: "unknown" }, daysOfSupply: { state: "stock_unknown" } }),
      row(4, { daysOfSupply: known(30) }),
      row(5, { daysOfSupply: known(3.4) }),
      row(6, { onHand: NONE, daysOfSupply: known(0) }),
    ];
    const before = structuredClone(input);
    expect(order(input)).toEqual([
      ["none_left", ["Wine 6"]], ["lasting", ["Wine 5", "Wine 4"]], ["stock_unknown", ["Wine 3"]],
      ["not_enough_history", ["Wine 2"]], ["no_usage", ["Wine 1"]],
    ]);
    expect(input).toEqual(before);
  });

  it("puts a poured wine with nothing left first even without enough history, but not one that was never poured", () => {
    expect(order([
      row(1, { onHand: NONE, averageDaily: null, daysOfSupply: { state: "not_enough_history" } }),
      row(2, { usageMl: 0, onHand: NONE, daysOfSupply: { state: "no_usage" } }),
    ])).toEqual([["none_left", ["Wine 1"]], ["no_usage", ["Wine 2"]]]);
  });

  it("never treats unknown stock as none", () => {
    expect(order([row(1, { onHand: { state: "unknown" }, averageDaily: null, daysOfSupply: { state: "not_enough_history" } })]))
      .toEqual([["not_enough_history", ["Wine 1"]]]);
  });

  it("puts a wine that is gone ahead of the ones in stock when neither was poured", () => {
    const idle = { usageMl: 0, daysOfSupply: { state: "no_usage" as const } };
    const young = { usageMl: 0, averageDaily: null, daysOfSupply: { state: "not_enough_history" as const } };
    expect(order([row(1, idle), row(2, { ...idle, onHand: { state: "unknown" } }), row(3, { ...idle, onHand: NONE }), row(4, young), row(5, { ...young, onHand: NONE })]))
      .toEqual([["not_enough_history", ["Wine 5", "Wine 4"]], ["no_usage", ["Wine 3", "Wine 1", "Wine 2"]]]);
  });

  it("breaks ties by the one poured more, then by name, vintage and size, and puts under 0.1 before 0.1", () => {
    const tied = { daysOfSupply: known(5) };
    expect(order([
      row(10, tied), row(2, tied), row(3, { ...tied, usageMl: 9000 }), row(4, { daysOfSupply: known(0.1) }), row(5, { usageMl: 1, daysOfSupply: known(0.1, true) }),
    ])).toEqual([["lasting", ["Wine 5", "Wine 4", "Wine 3", "Wine 2", "Wine 10"]]]);
    const alike = [row(1, { wineName: "Same", volumeMl: 1500 }), row(2, { wineName: "Same" }), row(3, { wineName: "Same", vintageYear: 2018 })];
    expect(groupRows(alike)[0].rows.map((item) => [item.vintageYear, item.volumeMl])).toEqual([[2018, 750], [2020, 750], [2020, 1500]]);
  });
});

describe("searchRows", () => {
  const rows = [row(1, { producerName: "Château Écart", wineName: "Rosé" }), row(2, { vintageKind: "non_vintage", vintageYear: null, volumeMl: 1500 })];
  it.each([["", 2], ["  ", 2], ["ecart rose", 1], ["1500ml nv", 1], ["1500 ml nv", 1], ["2020", 1], ["ecart nv", 0]])("%j finds %i", (query, count) => {
    expect(searchRows(rows, query)).toHaveLength(count);
  });
});

describe("isCostUp and filterIndexedRows", () => {
  const up = row(1, {
    cost: { state: "compared", latest: point("1650", 1), previous: point("1500", 2), changeMinor: "150", changePercent: "10.0" },
  });
  const same = row(2, {
    cost: { state: "compared", latest: point("1500", 1), previous: point("1500", 2), changeMinor: "0", changePercent: "0.0" },
  });
  const down = row(3, {
    onHand: NONE,
    daysOfSupply: { state: "known", days: 0 },
    cost: { state: "compared", latest: point("1400", 1), previous: point("1500", 2), changeMinor: "-100", changePercent: "-6.7" },
  });
  const mismatch = row(4, {
    cost: { state: "currency_mismatch", latest: point("1500", 1), previous: { ...point("1500", 2), currency: "EUR" } },
  });
  const noCost = row(5);

  it("identifies only positive compared cost movements as cost increases", () => {
    expect([isCostUp(up), isCostUp(same), isCostUp(down), isCostUp(mismatch), isCostUp(noCost)]).toEqual([true, false, false, false, false]);
  });

  it("counts and filters rows by group and cost_up without mutating input", () => {
    const indexed = indexPurchasingRows([up, same, down, mismatch, noCost]);
    expect(countPurchasingFilters(indexed)).toEqual({
      all: 5,
      byGroup: { none_left: 1, lasting: 4, stock_unknown: 0, not_enough_history: 0, no_usage: 0 },
      costUp: 1,
    });
    expect(filterIndexedRows(indexed, "cost_up").map((item) => item.wineName)).toEqual(["Wine 1"]);
    expect(filterIndexedRows(indexed, "none_left").map((item) => item.wineName)).toEqual(["Wine 3"]);
    expect(filterIndexedRows(indexed, "all")).toHaveLength(5);
  });
});

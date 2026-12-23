import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow, type LiveReconciliationParams } from "./index";
import { id, SCOPE, stubDb } from "./live-window.fixtures.test-helper";
import { at, BAR, rowFor, venueWeek } from "./live-window.scenario.test-helper";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");
/** Three vintages of one wine. */
const A = 300, B = 301, C = 302;
type Week = ReturnType<typeof venueWeek>;

const cellar = () => {
  const week = venueWeek();
  week.lot(1, A, at(1, "10:00"), 5);
  week.lot(2, B, at(1, "10:00"), 5);
  return week;
};
const lines = (a: number, b: number) => [{ lot: 1, before: 5, after: a }, { lot: 2, before: 5, after: b }];
/** A comes up one short and B one over, which is a swap only if no other vintage could be involved. */
async function swapOffered(week: Week, params: LiveReconciliationParams = {}) {
  const tables = week.tables();
  for (const lot of tables.stock_lots.data as { disposition: { line: { identity_snapshot: { wine_id: string } } } }[]) {
    lot.disposition.line.identity_snapshot.wine_id = id(5300);
  }
  const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, params, NOW);
  return [A, B].map((wine) => {
    const row = rowFor(view, wine)!;
    if (row.status === "unavailable") throw new Error(`refused: ${row.message}`);
    expect(Math.abs(row.variance!)).toBe(750);
    return row.unexplained === 0 && row.candidates.some((item) => item.kind === "wrong_package_or_vintage");
  });
}

describe("two vintages that mirror each other", () => {
  it("are offered as a swap when they are the only ones here", async () => {
    expect(await swapOffered(cellar().count(10, at(19, "23:00"), lines(5, 5)).count(11, at(20, "23:00"), lines(4, 6)))).toEqual([true, true]);
  });

  it("are not, when a third vintage was counted but could not be compared", async () => {
    const week = cellar();
    week.lot(3, C, at(1, "10:00"), 5);
    week.count(10, at(19, "23:00"), lines(5, 5)).count(11, at(20, "23:00"), [...lines(4, 6), { lot: 3, after: 5 }]);
    expect(await swapOffered(week)).toEqual([false, false]);
  });

  it("are still offered, however the counts are named, when the third vintage was gone before the first count, which found none", async () => {
    const gone = (found: { before: number; after: number }) => {
      const week = cellar();
      week.lot(3, C, at(1, "10:00"), 1);
      week.count(9, at(2, "23:00"), [{ lot: 3, after: 1 }]);
      week.service("open", at(3, "12:00"), 3, 60, 750, 750).service("pour", at(3, "13:00"), 3, 60, 750, 0).service("close", at(3, "14:00"), 3, 60, 0, 0);
      return week.count(10, at(19, "23:00"), [...lines(5, 5), { lot: 3, ...found }]).count(11, at(20, "23:00"), lines(4, 6));
    };
    for (const params of [{}, { closingSessionId: id(11) }]) expect(await swapOffered(gone({ before: 0, after: 0 }), params)).toEqual([true, true]);
    // A count that had to correct the records is no proof that none was here.
    expect(await swapOffered(gone({ before: 1, after: 0 }))).toEqual([false, false]);
  });

  it("are not, when a third vintage was compared between other counts", async () => {
    const week = cellar();
    week.lot(3, C, at(1, "10:00"), 5);
    week.count(9, at(18, "23:00"), [{ lot: 3, after: 5 }]).count(10, at(19, "23:00"), lines(5, 5))
      .count(11, at(20, "23:00"), [...lines(4, 6), { lot: 3, after: 5 }]);
    expect(await swapOffered(week)).toEqual([false, false]);
  });

  it("are not, when the till record of a third vintage is in dispute", async () => {
    const week = cellar();
    week.lot(3, C, at(1, "10:00"), 5);
    week.count(10, at(19, "23:00"), [...lines(5, 5), { lot: 3, after: 5 }])
      .sale(at(20, "20:00"), C, 750, "till-1").sale(at(20, "20:00"), 400, 750, "till-1", "r2")
      .count(11, at(20, "23:00"), [...lines(4, 6), { lot: 3, after: 5 }]);
    expect(await swapOffered(week)).toEqual([false, false]);
  });

  it("are not, when a third vintage was here and neither count listed it", async () => {
    const week = cellar();
    week.lot(3, C, at(1, "10:00"), 5);
    week.count(10, at(19, "23:00"), lines(5, 5)).count(11, at(20, "23:00"), lines(4, 6));
    expect(await swapOffered(week)).toEqual([false, false]);
  });

  it("are still offered, however the counts are named, when the third vintage came and was counted a day later", async () => {
    const week = cellar();
    week.count(10, at(19, "23:00"), lines(5, 5)).count(11, at(20, "23:00"), lines(4, 6));
    week.lot(3, C, at(21, "10:00"), 6);
    week.count(12, at(21, "18:00"), [{ lot: 3, after: 6 }]);
    for (const params of [{}, { closingSessionId: id(11) }, { openingAt: at(19, "23:00"), cutoff: at(20, "23:00") }]) {
      expect(await swapOffered(week, params)).toEqual([true, true]);
    }
  });

  it("are not, however the counts are named, when one was refunded and its sale is older than the days read", async () => {
    const refunded = () => cellar().sale(at(10, "20:00"), A, 750).refund(at(20, "20:00"), A, 750)
      .count(10, at(19, "23:00"), lines(5, 5)).count(11, at(20, "23:00"), lines(6, 4));
    // A count of anything on the 9th makes the default read go back past the sale.
    const longer = refunded();
    longer.lot(4, 400, at(1, "10:00"), 2);
    longer.count(9, at(9, "23:00"), [{ lot: 4, after: 2 }]);
    for (const week of [refunded(), longer]) {
      for (const params of [{}, { closingSessionId: id(11) }, { openingAt: at(19, "23:00"), cutoff: at(20, "23:00") }]) {
        expect(await swapOffered(week, params)).toEqual([false, false]);
      }
    }
  });

  it("are still offered when the third vintage was gone before the first count or came after the last", async () => {
    const week = cellar();
    week.lot(3, C, at(1, "10:00"), 1);
    week.service("open", at(2, "12:00"), 3, 60, 750, 750, BAR).service("pour", at(2, "13:00"), 3, 60, 750, 0, BAR)
      .service("close", at(2, "14:00"), 3, 60, 0, 0, BAR);
    week.count(10, at(19, "23:00"), lines(5, 5)).count(11, at(20, "23:00"), lines(4, 6));
    week.lot(4, 303, at(21, "10:00"), 6);
    expect(await swapOffered(week)).toEqual([true, true]);
  });

  describe("with a third vintage that held nothing at either count", () => {
    /** One bottle of C, sold long before the first count. */
    const withEmptyC = () => {
      const week = cellar();
      week.lot(3, C, at(1, "10:00"), 1);
      return week.service("open", at(3, "12:00"), 3, 60, 750, 750).service("pour", at(3, "13:00"), 3, 60, 750, 0).service("close", at(3, "14:00"), 3, 60, 0, 0);
    };
    const between = [{ closingSessionId: id(11) }, { openingAt: at(13, "23:00"), cutoff: at(20, "23:00") }];

    it("are not, when a bottle of it was found and used up between the counts", async () => {
      const week = withEmptyC().count(10, at(13, "23:00"), lines(5, 5)).count(12, at(15, "23:00"), [{ lot: 3, before: 0, after: 1 }]);
      week.service("open", at(16, "12:00"), 3, 61, 750, 750).service("pour", at(16, "13:00"), 3, 61, 750, 0).service("close", at(16, "14:00"), 3, 61, 0, 0)
        .count(11, at(20, "23:00"), lines(4, 6));
      for (const params of between) expect(await swapOffered(week, params)).toEqual([false, false]);
    });

    it("are not, when a glass of it was rung up between the counts", async () => {
      const week = withEmptyC().count(10, at(13, "23:00"), lines(5, 5)).sale(at(16, "20:00"), C, 750).count(11, at(20, "23:00"), lines(4, 6));
      for (const params of [{}, ...between]) expect(await swapOffered(week, params)).toEqual([false, false]);
    });

    it("are not, when it was in both counts and then counted twice more on its own", async () => {
      const none = { lot: 3, before: 0, after: 0 };
      const week = withEmptyC().count(9, at(12, "23:00"), [none]).count(10, at(18, "23:00"), [...lines(5, 5), none]).sale(at(19, "20:00"), C, 750).count(11, at(19, "23:00"), [...lines(4, 6), none]);
      week.count(12, at(20, "23:00"), [none]).count(13, at(21, "23:00"), [none]);
      for (const params of [{}, { closingSessionId: id(11) }]) expect(await swapOffered(week, params)).toEqual([false, false]);
    });

    it("are offered, however the counts are named, when the first count was the first ever of it and found none", async () => {
      const week = withEmptyC().count(10, at(19, "23:00"), [...lines(5, 5), { lot: 3, before: 0, after: 0 }]).count(11, at(20, "23:00"), lines(4, 6));
      for (const params of [{}, { closingSessionId: id(11) }]) expect(await swapOffered(week, params)).toEqual([true, true]);
    });
  });
});

import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow, type LiveReconciliationParams } from "./index";
import { id, SCOPE, stubDb, type StubOptions } from "./live-window.fixtures.test-helper";
import { at, rowFor, venueWeek } from "./live-window.scenario.test-helper";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");
const WINE = 300, OTHER = 301, BOTTLE = 60;
type Week = ReturnType<typeof venueWeek>;
const read = (week: Week, params: LiveReconciliationParams = {}, options: StubOptions = {}) =>
  readLiveReconciliationWindow(stubDb(week.tables(), options).client, SCOPE, params, NOW);
async function compared(week: Week, params: LiveReconciliationParams = {}) {
  const row = rowFor(await read(week, params), WINE);
  if (!row || row.status === "unavailable") throw new Error(`refused: ${row?.message}`);
  return row;
}
const causes = (row: Awaited<ReturnType<typeof compared>>) =>
  row.candidates.filter((item) => item.attributedMl !== 0).map((item) => [item.kind, item.attributedMl]);

/** One open bottle and nothing else, counted at 23:00 on the 19th and the 20th. */
const bar = () => {
  const week = venueWeek();
  week.lot(1, WINE, at(1, "10:00"), 1);
  return week.service("open", at(2, "12:00"), 1, BOTTLE, 750, 750);
};
const counted = (week: Week, session: number, day: number, ml: number) =>
  week.count(session, at(day, "23:00"), [{ lot: 1, bottle: BOTTLE, after: ml }]);

describe("a pour taken back explains nothing", () => {
  const night = () => counted(counted(bar(), 10, 19, 750).sale(at(20, "20:00"), WINE, 150, "till-1"), 11, 20, 750)
    .service("pour", at(20, "23:30"), 1, BOTTLE, 750, 600).match(at(20, "23:31"), "till-1", BOTTLE);

  it("names a pour made after the count while it stands", async () => {
    expect(causes(await compared(night()))).toEqual([["pour_after_cutoff", 150]]);
  });

  it("leaves the gap unexplained once that pour was undone, also after the count", async () => {
    const row = await compared(night().takeBack(at(20, "23:40"), BOTTLE));
    expect(row).toMatchObject({ expected: 600, counted: 750, variance: 150, unexplained: 150 });
    expect(causes(row)).toEqual([]);
  });
});

describe("a pour taken back only after the count", () => {
  const night = () => counted(counted(bar(), 10, 19, 750).service("pour", at(20, "20:00"), 1, BOTTLE, 750, 600), 11, 20, 600);

  it("still stood at the count, for a matched sale", async () => {
    const week = night().sale(at(20, "20:01"), WINE, 150, "till-1").match(at(20, "20:05"), "till-1", BOTTLE).takeBack(at(21, "09:00"), BOTTLE);
    expect(await compared(week)).toMatchObject({ expected: 600, counted: 600, variance: 0, unexplained: 0, linkedCount: 1 });
  });

  it("still stood at the count, for an unmatched pour while other wines were counted later", async () => {
    const before = await compared(night());
    const week = night().takeBack(at(21, "09:00"), BOTTLE);
    week.lot(2, OTHER, at(1, "10:00"), 3);
    week.count(12, at(19, "22:00"), [{ lot: 2, after: 3 }]).count(13, at(21, "10:00"), [{ lot: 2, after: 3 }]);
    const after = await compared(week);
    expect(after.window).toMatchObject({ openingAt: at(19, "23:00"), cutoff: at(20, "23:00") });
    const figures = ({ expected, counted: found, variance, unexplained, linkedCount }: typeof after) => ({ expected, found, variance, unexplained, linkedCount });
    expect(figures(after)).toEqual(figures(before));
    expect(causes(after)).toEqual(causes(before));
    expect(before).toMatchObject({ expected: 750, counted: 600, variance: -150, unexplained: 0 });
  });
});

describe("a refund gives back only a sale whose wine stayed", () => {
  const poured = () => bar().service("pour", at(18, "20:00"), 1, BOTTLE, 750, 600).sale(at(18, "20:01"), WINE, 150, "till-1");
  const refunded = (week: Week) => counted(counted(week, 10, 19, 600).refund(at(20, "20:00"), WINE, 150), 11, 20, 750);

  it("does not use an earlier sale that was matched to a pour that still stands", async () => {
    const row = await compared(refunded(poured().match(at(18, "20:05"), "till-1", BOTTLE)));
    expect(row).toMatchObject({ variance: 150, unexplained: 150 });
    expect(causes(row)).toEqual([]);
  });

  it("uses it once that pour was taken back before the counts", async () => {
    const week = bar().service("pour", at(18, "20:00"), 1, BOTTLE, 750, 600).sale(at(18, "20:01"), WINE, 150, "till-1")
      .match(at(18, "20:05"), "till-1", BOTTLE).takeBack(at(18, "20:30"), BOTTLE);
    expect(causes(await compared(refunded(week)))).toEqual([["void_or_refund", 150]]);
  });

  it("does not use a sale whose till record has another version, whatever its date or wine", async () => {
    const one = bar().sale(at(18, "20:00"), WINE, 150, "till-1");
    expect(causes(await compared(refunded(one)))).toEqual([["void_or_refund", 150]]);
    const older = bar().sale(at(18, "20:00"), WINE, 150, "till-1").sale("2026-10-01T20:00:00.000000Z", WINE, 150, "till-1", "r2");
    const later = bar().sale(at(18, "20:00"), WINE, 150, "till-1").sale(at(21, "20:00"), WINE, 150, "till-1", "r2");
    const elsewhere = bar().sale(at(18, "20:00"), WINE, 150, "till-1").sale(at(18, "20:00"), OTHER, 150, "till-1", "r2");
    for (const week of [older, later, elsewhere]) expect((await compared(refunded(week))).unexplained).toBe(150);
  });

  it("does not use a sale from before the days read, even when a later match brings it in", async () => {
    // The refund on the 11th already gave this sale back, and nothing in the read says so.
    const week = bar().sale(at(10, "20:00"), WINE, 150, "till-1").refund(at(11, "20:00"), WINE, 150)
      .service("pour", at(18, "20:00"), 1, BOTTLE, 750, 600);
    counted(week, 10, 19, 600).match(at(20, "12:00"), "till-1", BOTTLE).takeBack(at(20, "13:00"), BOTTLE).refund(at(20, "20:00"), WINE, 150);
    const row = await compared(counted(week.service("pour", at(20, "21:00"), 1, BOTTLE, 750, 600), 11, 20, 750));
    expect(row).toMatchObject({ variance: 150 });
    expect(causes(row)).toEqual([]);
  });

  it("leaves the gap unexplained when the sale is older than the days read before the first count", async () => {
    expect(causes(await compared(refunded(bar().sale(at(10, "20:00"), WINE, 150))))).toEqual([]);
  });
});

describe("sales history is read only where the comparison needs it", () => {
  it("compares two nights at a venue with more than 10,000 older sales", async () => {
    const week = counted(counted(bar(), 10, 19, 750), 11, 20, 750);
    for (let n = 0; n < 10_050; n += 1) week.sale("2026-06-01T20:00:00.000000Z", WINE, 150);
    expect(await compared(week)).toMatchObject({ variance: 0 });
  });

  it("still finds a till record's other version from months ago, which leaves tonight's sale unclear", async () => {
    const week = counted(counted(bar(), 10, 19, 750).sale(at(20, "20:00"), WINE, 150, 'till "1", (a)'), 11, 20, 600)
      .sale("2026-06-01T20:00:00.000000Z", WINE, 300, 'till "1", (a)', "r2");
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", reason: "ambiguous_revision" });
  });
});

describe("matches made during the shift", () => {
  const night = () => counted(bar().service("pour", at(19, "17:00"), 1, BOTTLE, 750, 600).sale(at(19, "17:01"), WINE, 150, "till-1"), 10, 19, 600);

  it("counts a match of two records from before the opening count", async () => {
    const row = await compared(counted(night().match(at(20, "19:00"), "till-1", BOTTLE), 11, 20, 600));
    expect(row).toMatchObject({ linkedCount: 1, variance: 0, unexplained: 0 });
  });

  it("refuses a match whose sale or pour cannot be read, and never drops it", async () => {
    for (const table of ["pilot_pos_observations", "physical_stock_events"]) {
      const tables = counted(night().match(at(20, "19:00"), "till-1", BOTTLE), 11, 20, 600).tables();
      const link = (tables.pilot_pos_links.data as Record<string, unknown>[])[0];
      tables[table].data = (tables[table].data as Record<string, unknown>[])
        .filter((row) => row.id !== link.observation_id && row.id !== link.physical_event_id);
      await expect(readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW)).rejects.toMatchObject({ code: "reconciliation_read_unavailable" });
    }
  });
});

it("refuses an undo whose original cannot be read", async () => {
  const week = counted(counted(bar().service("pour", at(18, "20:00"), 1, BOTTLE, 750, 600), 10, 19, 600)
    .takeBack(at(20, "12:00"), BOTTLE, id(999_999)), 11, 20, 750);
  await expect(read(week)).rejects.toMatchObject({ code: "reconciliation_read_unavailable" });
});

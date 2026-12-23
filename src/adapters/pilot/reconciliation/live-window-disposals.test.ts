import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow, type LiveReconciliationParams } from "./index";
import { id, SCOPE, stubDb, type TableMap } from "./live-window.fixtures.test-helper";
import { at, BAR, CELLAR, rowFor, venueWeek } from "./live-window.scenario.test-helper";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");
const WINE = 300, OTHER = 301, BOTTLE = 60;
type Week = ReturnType<typeof venueWeek>;
const readTables = (tables: TableMap, params: LiveReconciliationParams = {}) =>
  readLiveReconciliationWindow(stubDb(tables).client, SCOPE, params, NOW);
const read = async (week: Week, params: LiveReconciliationParams = {}) => rowFor(await readTables(week.tables(), params), WINE);

const MISSED = { status: "unavailable", variance: null, message: expect.stringMatching(/a count left out/) };
const NOT_AT_OPENING = { status: "unavailable", variance: null, message: expect.stringMatching(/opening count did not cover/) };
const NOT_AT_CLOSING = { status: "unavailable", variance: null, message: expect.stringMatching(/not in the closing count/) };

/** The row's numbers, once explained plus unexplained is known to equal the gap. */
async function compared(week: Week, params: LiveReconciliationParams = {}) {
  const row = await read(week, params);
  if (!row || row.status === "unavailable") throw new Error(`refused: ${row?.message}`);
  expect(row.attributed! + row.unexplained!).toBe(row.variance);
  return { expected: row.expected, variance: row.variance, unexplained: row.unexplained };
}

/** Every way a bottle ends in one event. An open bottle was opened long before the counts. */
const DISPOSALS = [
  { name: "a sealed bottle written off", kind: "write_off", from: "sealed", ml: 750 },
  { name: "a full open bottle written off", kind: "write_off", from: "open", ml: 750 },
  { name: "the rest of a part-used bottle written off", kind: "write_off", from: "open", ml: 400 },
  { name: "a sealed bottle sold whole", kind: "pour", from: "sealed", ml: 750 },
] as const;
type Disposal = (typeof DISPOSALS)[number];

/** Lot 1 is always counted. Lot 2 holds the one bottle under test. */
function stocked({ from, ml }: Disposal) {
  const week = venueWeek();
  week.lot(1, WINE, at(1, "10:00"), 5);
  week.lot(2, WINE, at(1, "10:00"), 1);
  if (from === "open") week.service("open", at(2, "18:00"), 2, BOTTLE, 750, 750);
  if (ml < 750) week.service("pour", at(2, "19:00"), 2, BOTTLE, 750, ml);
  return week;
}
const end = (week: Week, { kind, from, ml }: Disposal, when: string) => week.dispose(kind, when, 2, BOTTLE, from, ml);
const count = (week: Week, session: number, day: number, { from, ml }: Disposal, listed: boolean) =>
  week.count(session, at(day, "23:00"), [
    { lot: 1, after: 5 }, ...(listed ? [from === "sealed" ? { lot: 2, after: 1 } : { lot: 2, bottle: BOTTLE, after: ml }] : []),
  ]);

describe.each(DISPOSALS)("$name", (disposal) => {
  const { kind, ml } = disposal;
  /** A till line stands behind a bottle sold whole. A write-off needs none. */
  const sold = (week: Week, when: string) => (kind === "pour" ? week.sale(when, WINE, 750) : week);

  it("is followed inside the window", async () => {
    const week = count(stocked(disposal), 10, 19, disposal, true);
    sold(end(week, disposal, at(20, "18:00")), at(20, "18:01"));
    expect(await compared(count(week, 11, 20, disposal, false))).toEqual({ expected: 3750, variance: 0, unexplained: 0 });
  });

  it("does not hide another bottle that went missing", async () => {
    const week = count(stocked(disposal), 10, 19, disposal, true);
    sold(end(week, disposal, at(20, "18:00")), at(20, "18:01")).count(11, at(20, "23:00"), [{ lot: 1, before: 5, after: 4 }]);
    expect(await compared(week)).toMatchObject({ expected: 3750, variance: -750 });
  });

  it("leaves nothing behind when it is undone inside the window", async () => {
    const week = count(stocked(disposal), 10, 19, disposal, true);
    end(week, disposal, at(20, "18:00")).takeBack(at(20, "18:05"), BOTTLE);
    expect(await compared(count(week, 11, 20, disposal, true))).toEqual({ expected: 3750 + ml, variance: 0, unexplained: 0 });
  });

  it("must be in the closing count when it is undone inside the window", async () => {
    const week = count(stocked(disposal), 10, 19, disposal, true);
    end(week, disposal, at(20, "18:00")).takeBack(at(20, "18:05"), BOTTLE);
    expect(await read(count(week, 11, 20, disposal, false))).toMatchObject(NOT_AT_CLOSING);
  });

  it("was still here for two counts that missed it, when it ended after them", async () => {
    const week = count(count(stocked(disposal), 10, 19, disposal, false), 11, 20, disposal, false);
    expect(await read(end(week, disposal, at(21, "12:00")))).toMatchObject(MISSED);
  });

  it("was still here for two counts that missed it, when it ended and came back after them", async () => {
    const week = count(count(stocked(disposal), 10, 19, disposal, false), 11, 20, disposal, false);
    expect(await read(end(week, disposal, at(21, "12:00")).takeBack(at(21, "12:05"), BOTTLE))).toMatchObject(MISSED);
  });

  it("was rightly left out of two counts, when it ended before them", async () => {
    const week = end(stocked(disposal), disposal, at(10, "18:00"));
    expect(await compared(count(count(week, 10, 19, disposal, false), 11, 20, disposal, false))).toMatchObject({ variance: 0 });
  });

  it("was rightly left out of two counts, when it ended before them and came back after", async () => {
    const week = end(stocked(disposal), disposal, at(10, "18:00"));
    count(count(week, 10, 19, disposal, false), 11, 20, disposal, false).takeBack(at(21, "12:00"), BOTTLE);
    expect(await compared(week)).toMatchObject({ variance: 0 });
    // Ended a second time since: still not here at either count.
    expect(await compared(end(week, disposal, at(21, "13:00")))).toMatchObject({ variance: 0 });
  });

  it("keeps each window right when it ends in one and comes back in the next", async () => {
    const week = count(stocked(disposal), 10, 18, disposal, true);
    sold(end(week, disposal, at(19, "18:00")), at(19, "18:01"));
    count(week, 11, 19, disposal, false).takeBack(at(20, "18:00"), BOTTLE);
    count(week, 12, 20, disposal, true);
    expect(await compared(week, { cutoff: at(19, "23:00") })).toEqual({ expected: 3750, variance: 0, unexplained: 0 });
    // Undoing a write-off puts its wine back in what is expected. The till line of a sale stands until it is voided,
    // so a returned sale is a gap this window cannot explain.
    expect(await compared(week)).toEqual(kind === "pour"
      ? { expected: 3750, variance: 750, unexplained: 750 } : { expected: 3750 + ml, variance: 0, unexplained: 0 });
  });

  it("is refused when the opening count missed the bottle, undone or not", async () => {
    const week = count(stocked(disposal), 10, 19, disposal, false);
    end(week, disposal, at(20, "18:00"));
    expect(await read(count(week, 11, 20, disposal, false))).toMatchObject(NOT_AT_OPENING);
    const undone = count(stocked(disposal), 10, 19, disposal, false);
    end(undone, disposal, at(20, "18:00")).takeBack(at(20, "18:05"), BOTTLE);
    expect(await read(count(undone, 11, 20, disposal, true))).toMatchObject(NOT_AT_OPENING);
  });

  it("does not come back through an undo that names another bottle's event", async () => {
    const week = stocked(disposal);
    week.lot(3, OTHER, at(1, "10:00"), 1);
    end(week.dispose("write_off", at(9, "18:00"), 3, 61, "sealed"), disposal, at(10, "18:00"));
    const other = (week.tables().physical_stock_events.data as { id: string; bottle_id: string }[]).find((row) => row.bottle_id === id(61))!;
    count(week, 10, 19, disposal, false).takeBack(at(20, "18:00"), BOTTLE, other.id);
    expect(await read(count(week, 11, 20, disposal, true))).toMatchObject(NOT_AT_OPENING);
  });
});

describe("bottles that end without being opened, elsewhere in the read", () => {
  it.each(["write_off", "pour"] as const)("follows a delivery whose only bottle left whole (%s)", async (kind) => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).lot(2, WINE, at(20, "12:00"), 1);
    week.dispose(kind, at(20, "18:00"), 2, BOTTLE, "sealed", 750, BAR).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    if (kind === "pour") week.sale(at(20, "18:01"), WINE, 750);
    expect(await compared(week)).toEqual({ expected: 3750, variance: 0, unexplained: 0 });
  });

  it("takes the bottle from the place it stood in", async () => {
    const twoPlaces = (counted: number) => {
      const week = venueWeek();
      week.lot(1, WINE, at(1, "10:00"), 2);
      return week.move(at(2, "10:00"), 1, 50, CELLAR, BAR)
        .count(10, at(19, "23:00"), [{ lot: 1, after: 1 }, { lot: 1, place: BAR, after: 1 }])
        .dispose("write_off", at(20, "18:00"), 1, 50, "sealed", 750, BAR)
        .count(11, at(20, "23:00"), [{ lot: 1, place: counted, after: counted === BAR ? 0 : 1 }]);
    };
    expect(await compared(twoPlaces(CELLAR))).toMatchObject({ variance: 0 });
    // The cellar still holds its bottle, so a count of the bar alone is not enough.
    expect(await read(twoPlaces(BAR))).toMatchObject(NOT_AT_CLOSING);
  });

  it("accepts a returned bottle in a delivery that was taken back later in the same window", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    const receive = week.lot(2, WINE, at(1, "11:00"), 1);
    week.dispose("write_off", at(10, "18:00"), 2, BOTTLE, "sealed").count(10, at(19, "23:00"), [{ lot: 1, after: 5 }])
      .takeBack(at(20, "10:00"), BOTTLE).reverse(receive, at(20, "11:00")).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    expect(await compared(week)).toMatchObject({ expected: 3750, variance: 0 });
  });

  it.each([["inside the window", 20], ["after both counts", 21]])("says it cannot tell when a write-off %s does not say what it ended", async (_, day) => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).dispose("write_off", at(day, "18:00"), 1, BOTTLE, "sealed")
      .count(11, at(20, "23:00"), [{ lot: 1, after: day === 20 ? 4 : 5 }]);
    const tables = week.tables();
    const row = (tables.physical_stock_events.data as { event_kind: string; before_state: unknown }[]).find((item) => item.event_kind === "write_off")!;
    row.before_state = { remainingMl: 750 };
    expect(rowFor(await readTables(tables), WINE)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/Too much has changed/) });
  });

  it("treats a write-off between two parts of a night as a change", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 2);
    week.count(10, at(18, "20:00"), [{ lot: 1, after: 5 }]).dispose("write_off", at(18, "21:00"), 1, BOTTLE, "sealed")
      .count(11, at(18, "23:00"), [{ lot: 2, after: 2 }]).count(12, at(19, "23:00"), [{ lot: 1, after: 4 }, { lot: 2, after: 2 }]);
    expect(await read(week)).toMatchObject({ status: "unavailable", variance: null });
  });

  it("knows a delivery is used up, or not, when today's stock cannot be read whole", async () => {
    const cellar = Array.from({ length: 10_001 }, (_, i) => ({
      lot_id: id(200_000 + i), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, custody_location_id: id(CELLAR), package_count: 1,
    }));
    const delivered = (undone: boolean) => {
      const week = venueWeek();
      week.lot(1, OTHER, at(1, "10:00"), 5);
      week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).lot(2, WINE, at(20, "12:00"), 2);
      week.dispose("write_off", at(20, "18:00"), 2, 60, "sealed").dispose("pour", at(20, "18:10"), 2, 61, "sealed");
      if (undone) week.takeBack(at(20, "18:20"), 61);
      return { ...week.count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]).tables(), stock_cellar: { data: cellar, error: null } };
    };
    expect(rowFor(await readTables(delivered(false)), WINE)).toBeUndefined();
    expect(rowFor(await readTables(delivered(true)), WINE)).toMatchObject({ message: expect.stringMatching(/no count has covered/) });
  });
});

describe("losses when wines have different windows", () => {
  it("gives each wine only the losses between its own two counts", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, OTHER, at(1, "10:00"), 4);
    week.service("open", at(2, "18:00"), 1, BOTTLE, 750, 750)
      .count(10, at(18, "23:00"), [{ lot: 1, after: 4 }, { lot: 1, bottle: BOTTLE, after: 750 }])
      .service("pour", at(19, "12:00"), 1, BOTTLE, 750, 600).comp(at(19, "12:05"), BOTTLE)
      .dispose("write_off", at(19, "13:00"), 1, 61, "sealed")
      .count(11, at(19, "23:00"), [{ lot: 1, after: 3 }, { lot: 1, bottle: BOTTLE, after: 600 }, { lot: 2, after: 4 }])
      .dispose("write_off", at(20, "13:00"), 2, 62, "sealed").count(12, at(20, "23:00"), [{ lot: 2, after: 3 }]);
    const view = await readTables(week.tables());
    expect(rowFor(view, WINE)).toMatchObject({ status: "available", expected: 2850, variance: 0, window: { cutoff: at(19, "23:00") } });
    expect(rowFor(view, OTHER)).toMatchObject({ status: "available", expected: 2250, variance: 0, window: { openingAt: at(19, "23:00") } });
  });

  it("leaves out a comp recorded after the wine's own closing count", async () => {
    const night = (comped: boolean) => {
      const week = venueWeek();
      week.lot(1, WINE, at(1, "10:00"), 1);
      week.lot(2, OTHER, at(1, "10:00"), 4);
      week.service("open", at(2, "18:00"), 1, BOTTLE, 750, 750).count(10, at(18, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 750 }])
        .service("pour", at(19, "12:00"), 1, BOTTLE, 750, 600)
        .count(11, at(19, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 600 }, { lot: 2, after: 4 }]);
      if (comped) week.comp(at(20, "10:00"), BOTTLE);
      return week.count(12, at(20, "23:00"), [{ lot: 2, after: 4 }]);
    };
    const row = await read(night(true));
    expect(row).toMatchObject({ status: "available", expected: 750, variance: -150 });
    // The same answer as when nobody had recorded the comp yet.
    expect(row).toEqual(await read(night(false)));
  });

  it("reads a comped pour from before everything the report reads", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 1);
    week.service("open", at(2, "18:00"), 1, BOTTLE, 750, 750).service("pour", at(18, "22:00"), 1, BOTTLE, 750, 600)
      .count(10, at(19, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 600 }]).comp(at(20, "10:00"), BOTTLE)
      .count(11, at(20, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 600 }]);
    expect(await compared(week)).toMatchObject({ expected: 450, variance: 150, unexplained: 0 });
  });
});

describe("reading today's stock while service goes on", () => {
  it("reads undos before stock and bottles leaving after it, and never ordinary pours", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    const { client, queries } = stubDb(week.tables());
    await readLiveReconciliationWindow(client, SCOPE, {}, NOW);
    const later = queries.map((query, order) => ({ ...query, order }))
      .filter((query) => query.table === "physical_stock_events" && query.ltes.length === 0 && query.gtes.length > 0);
    const stockAt = queries.flatMap((query, order) => (["stock_cellar", "pilot_stock_bottles"].includes(query.table) ? [order] : []));
    const asking = (kind: string) => later.filter((query) =>
      query.eqs.some(([, value]) => value === kind) || query.ins.some(([, values]) => values.includes(kind)));
    expect(asking("undo").every(({ order }) => order < Math.min(...stockAt))).toBe(true);
    for (const kind of ["open", "write_off", "pour"]) {
      expect(asking(kind)).not.toHaveLength(0);
      expect(asking(kind).every(({ order }) => order > Math.max(...stockAt)), kind).toBe(true);
    }
    for (const { eqs } of asking("pour")) expect(eqs).toContainEqual(["before_state->>status", "sealed"]);
    for (const { eqs } of asking("undo")) expect(eqs).toContainEqual(["before_state->>status", "closed"]);
  });
});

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

  it("no longer counts as matched when the pour was taken back before the count", async () => {
    const week = counted(counted(bar(), 10, 19, 750).service("pour", at(20, "20:00"), 1, BOTTLE, 750, 600)
      .sale(at(20, "20:01"), WINE, 150, "till-1").match(at(20, "20:05"), "till-1", BOTTLE).takeBack(at(20, "20:30"), BOTTLE), 11, 20, 750);
    expect(await compared(week)).toMatchObject({ linkedCount: 0, variance: 150, unexplained: 150 });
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

  it("uses it once that pour was taken back between the same two counts", async () => {
    const week = counted(bar(), 10, 19, 750).service("pour", at(20, "19:00"), 1, BOTTLE, 750, 600).sale(at(20, "19:01"), WINE, 150, "till-1")
      .match(at(20, "19:05"), "till-1", BOTTLE).takeBack(at(20, "19:30"), BOTTLE).refund(at(20, "20:00"), WINE, 150);
    expect(causes(await compared(counted(week, 11, 20, 750)))).toEqual([["void_or_refund", 150]]);
  });

  it("does not use an earlier one: a count between the pour and the sale may have used it already", async () => {
    const row = await compared(refunded(poured().match(at(18, "20:05"), "till-1", BOTTLE).takeBack(at(18, "20:30"), BOTTLE)));
    expect(row).toMatchObject({ variance: 150, unexplained: 150 });
    expect(causes(row)).toEqual([]);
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

describe("a match with an earlier sale whose record is disputed", () => {
  /** Poured and matched on the 20th, sold on 1 December. */
  const night = (other?: (week: Week) => Week) => {
    const week = bar().sale(at(3, "20:00"), WINE, 150, "till-1");
    counted(week, 10, 19, 750).service("pour", at(20, "20:00"), 1, BOTTLE, 750, 600).match(at(20, "20:05"), "till-1", BOTTLE);
    return counted(other ? other(week) : week, 11, 20, 600);
  };

  it("explains the shortage while the record has one version", async () => {
    expect(await compared(night())).toMatchObject({ variance: -150, unexplained: 0 });
  });

  it("explains nothing when another version names another quantity or another wine", async () => {
    for (const other of [
      (week: Week) => week.sale(at(3, "20:00"), WINE, 75, "till-1", "r2"),
      (week: Week) => week.sale(at(3, "20:00"), OTHER, 150, "till-1", "r2"),
    ]) {
      const row = await compared(night(other));
      expect(row).toMatchObject({ variance: -150, unexplained: -150 });
      expect(causes(row)).toEqual([]);
    }
  });
});

describe("a venue with many sales", () => {
  /** 22 nightly counts of every wine, and `perDay` sales a day spread over them. */
  const nights = (wines: number, perDay: number) => {
    const week = venueWeek();
    const all = Array.from({ length: wines }, (_, n) => n);
    for (const n of all) week.lot(n + 1, WINE + n, "2026-11-01T10:00:00.000000Z", 5);
    const day = (n: number, time: string) => new Date(Date.parse(at(1, time)) + (n - 2) * 86_400_000).toISOString().replace("Z", "000Z");
    for (let n = 0; n < 22; n += 1) {
      for (let sold = 0; sold < perDay; sold += 1) week.sale(day(n, "19:00"), WINE + (sold % wines), 150);
      if (n === 21) for (const wine of all) week.refund(day(n, "20:00"), WINE + wine, 150);
      week.count(1_000 + n, day(n, "23:00"), all.map((wine) => ({ lot: wine + 1, after: 5 })));
    }
    return week;
  };

  it("compares every wine on a night when each had a refund", async () => {
    const view = await read(nights(24, 480));
    expect(view.packages).toHaveLength(24);
    expect(view.packages.map((row) => row.status)).toEqual(Array(24).fill("available"));
    // The seven days before the opening count were still used, so each refund found its sale.
    expect(view.packages.every((row) => row.status === "available" && row.candidates.some((item) => item.kind === "void_or_refund" && item.attributedMl === 150))).toBe(true);
  }, 30_000);

  it("asks for matches and other versions only for the days compared, not for every day read", async () => {
    const { client, queries } = stubDb(nights(24, 100).tables());
    await readLiveReconciliationWindow(client, SCOPE, {}, NOW);
    const reads = queries.filter((query) => !query.head);
    const ids = (table: string, column: string) => reads.filter((query) => query.table === table)
      .flatMap((query) => query.ins.flatMap(([name, values]) => (name === column ? values : [])));
    // Refunds look back seven days before the opening count: 8 of the 22 days, 100 sales each.
    expect(ids("pilot_pos_links", "observation_id").length).toBeLessThanOrEqual(900);
    expect(reads.filter((query) => query.table === "pilot_pos_links").length).toBeLessThan(15);
    // The check at the end asks each question at most once more.
    expect(queries.length - reads.length).toBeLessThanOrEqual(reads.length);
    expect(ids("pilot_pos_observations", "package_id")).toEqual([]);
  }, 30_000);

  it("refuses only the wine compared over too many records, and compares the others", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, OTHER, at(1, "10:00"), 5);
    week.count(9, at(18, "23:00"), [{ lot: 1, after: 5 }]).count(10, at(19, "23:00"), [{ lot: 2, after: 5 }]);
    for (let n = 0; n < 6_000; n += 1) week.sale(at(19, "20:00"), WINE, 150).sale(at(20, "20:00"), WINE, 150);
    week.count(11, at(20, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, after: 5 }]);
    const view = await read(week);
    expect(rowFor(view, OTHER)).toMatchObject({ status: "available", variance: 0 });
    expect(rowFor(view, WINE)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/more sales or stock changes between these two counts/) });
  }, 30_000);

  it("cites every part of a refused count with its own time and quantity, and keeps the other vintage's dispute", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 2);
    week.lot(3, OTHER, at(1, "10:00"), 5);
    week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, after: 2 }, { lot: 3, after: 5 }]);
    for (let n = 0; n < 10_001; n += 1) week.sale(at(20, "20:00"), WINE, 150);
    week.sale(at(20, "20:00"), OTHER, 150, "till-x").sale(at(20, "20:00"), 400, 150, "till-x", "r2");
    week.count(11, at(20, "22:00"), [{ lot: 1, after: 5 }]).count(12, at(20, "23:00"), [{ lot: 2, after: 2 }, { lot: 3, after: 5 }]);
    const tables = week.tables();
    // Two vintages of one wine are calculated together.
    for (const lot of tables.stock_lots.data as { disposition: { line: { identity_snapshot: { wine_id: string } } } }[]) lot.disposition.line.identity_snapshot.wine_id = id(5300);
    const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW);
    const row = rowFor(view, WINE)!;
    expect(row).toMatchObject({ status: "unavailable", message: expect.stringMatching(/more sales or stock changes/) });
    expect(row.citations.map(({ occurredAt, detail }) => [occurredAt, detail]).sort()).toEqual([[at(20, "22:00"), "5 sealed"], [at(20, "23:00"), "2 sealed"]]);
    expect(rowFor(view, OTHER)).toMatchObject({ status: "unavailable", reason: "ambiguous_revision" });
    expect(view.exceptions).toHaveLength(1);
  }, 30_000);
});

describe("counts far apart at a busy venue", () => {
  const month = (sales: (week: ReturnType<typeof venueWeek>) => void) => {
    const week = venueWeek();
    for (const lot of [1, 2, 3]) week.lot(lot, WINE + lot, at(1, "09:00"), 5);
    const all = [1, 2, 3].map((lot) => ({ lot, after: 5 }));
    week.count(10, at(1, "10:00"), all);
    sales(week);
    return week.count(11, at(20, "23:00"), all);
  };

  it("refuses only the wine with too many sales of its own between the two counts", async () => {
    const view = await read(month((week) => {
      for (let n = 0; n < 10_001; n += 1) week.sale(at(10, "20:00"), WINE + 1, 150);
      week.sale(at(10, "21:00"), WINE + 2, 150);
    }));
    expect(rowFor(view, WINE + 1)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/more sales or stock changes between these two counts/) });
    expect(rowFor(view, WINE + 2)).toMatchObject({ status: "available", expected: 3_600, variance: 150 });
    expect(rowFor(view, WINE + 3)).toMatchObject({ status: "available", variance: 0 });
  }, 30_000);

  it("compares every wine when only all of them together have too many", async () => {
    const view = await read(month((week) => { for (let n = 0; n < 12_000; n += 1) week.sale(at(10, "20:00"), WINE + 1 + (n % 3), 1); }));
    for (const lot of [1, 2, 3]) expect(rowFor(view, WINE + lot)).toMatchObject({ status: "available", variance: 4_000 });
    expect(view.inputSha256).toMatch(/^[0-9a-f]{64}$/);
  }, 30_000);

  it("reads more than 10,000 matches made between the two counts", async () => {
    const tables = month(() => {}).tables();
    const [sale] = venueWeek().sale(at(1, "09:30"), WINE + 1, 150, "till-1").tables().pilot_pos_observations.data as Record<string, unknown>[];
    const scoped = { owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId };
    for (let n = 0; n < 10_001; n += 1) {
      (tables.pilot_pos_observations.data as unknown[]).push({ ...sale, id: id(200_000 + n), source_event_id: `t${n}` });
      (tables.physical_stock_events.data as unknown[]).push({
        id: id(300_000 + n), ...scoped, operation_id: id(400_000 + n), bottle_id: id(BOTTLE), lot_id: id(1), custody_location_id: id(801),
        event_kind: "pour", before_state: { remainingMl: 750 }, after_state: { remainingMl: 600 }, occurred_at: at(1, "09:31"), reverses_event_id: null,
      });
      (tables.pilot_pos_links.data as unknown[]).push({
        id: id(500_000 + n), ...scoped, observation_id: id(200_000 + n), physical_event_id: id(300_000 + n), linked_at: at(10, "20:00"),
      });
    }
    const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW);
    expect(rowFor(view, WINE + 1)?.status).toBe("unavailable");
    expect(rowFor(view, WINE + 2)).toMatchObject({ status: "available", variance: 0 });
  }, 30_000);

  it("still refuses a stretch too busy to read at all", async () => {
    const week = month((busy) => { for (let n = 0; n < 30_001; n += 1) busy.sale(at(10, "20:00"), WINE + 1, 150); });
    await expect(read(week)).rejects.toMatchObject({ code: "reconciliation_limit_exceeded" });
  }, 30_000);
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

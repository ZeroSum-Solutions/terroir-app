import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow } from "./index";
import { id, SCOPE, stubDb, UNDONE_LIST_RPC, type RecordedQuery, type TableMap } from "./live-window.fixtures.test-helper";
import { at, rowFor, venueWeek } from "./live-window.scenario.test-helper";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");
const WINE = 300, BOTTLE = 60;
type Week = ReturnType<typeof venueWeek>;
type Row = Record<string, unknown>;

/**
 * Reads the venue as it is when each query is answered. `change` adds to it once, just before the
 * first answer that `when` picks.
 */
async function readDuring(week: Week, when: (query: RecordedQuery) => boolean, change: (week: Week, now: TableMap) => void) {
  const tables = week.tables();
  let done = false;
  const { client } = stubDb(tables, {
    beforeAnswer: (query, now: TableMap) => {
      if (done || !when(query)) return;
      done = true;
      const before = new Map(Object.entries(week.tables()).map(([name, { data }]) => [name, (data as Row[]).length]));
      change(week, now);
      for (const [name, { data }] of Object.entries(week.tables())) (now[name].data as Row[]).push(...(data as Row[]).slice(before.get(name)));
    },
  });
  const view = await readLiveReconciliationWindow(client, SCOPE, {}, NOW);
  expect(done).toBe(true);
  return rowFor(view, WINE);
}

describe("records saved for dates that were already read", () => {
  it("sees a count begun before the closing one and saved just before today's stock is read", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 1);
    // Both nights missed lot 2. The late count then finds none of it, so today's stock no longer shows it.
    week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    const row = await readDuring(week, (query) => query.table === "stock_cellar", (late, now) => {
      late.count(12, at(20, "22:55"), [{ lot: 2, before: 1, after: 0 }]);
      now.stock_cellar.data = (now.stock_cellar.data as Row[]).filter((cell) => cell.lot_id !== id(2));
    });
    expect(row).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/the opening count did not cover/) });
  });

  it("counts sales imported between two batches of older nights", async () => {
    const busy = () => {
      const week = venueWeek();
      week.lot(1, WINE, at(1, "10:00"), 1);
      week.lot(2, 400, at(1, "10:00"), 1);
      week.service("open", at(1, "12:00"), 1, BOTTLE, 750, 750).count(9, at(2, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 750 }]);
      for (let day = 3; day < 20; day += 1) week.count(20 + day, at(day, "23:00"), [{ lot: 2, after: 1 }]);
      return week.count(11, at(20, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 450 }]);
    };
    const sales = (week: Week) => { week.sale(at(20, "20:00"), WINE, 150).sale(at(20, "21:00"), WINE, 150); };
    const older = (query: RecordedQuery) => query.table === "pilot_pos_observations" && query.ltes.some(([, value]) => value < at(20, "00:00"));
    expect(await readDuring(busy(), older, sales)).toMatchObject({ expected: 450, variance: 0, unexplained: 0 });
  });

  it("counts a refund imported for the days before the counts, so its sale is not given back twice", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 1);
    week.service("open", at(1, "12:00"), 1, BOTTLE, 750, 750);
    week.sale(at(18, "19:00"), WINE, 150).count(10, at(19, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 750 }]);
    week.sale(at(20, "19:00"), WINE, 150).refund(at(20, "20:00"), WINE, 150).refund(at(20, "21:00"), WINE, 150)
      .count(11, at(20, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 750 }]);
    const lines = async (change: (late: Week) => void) => {
      const row = await readDuring(week, (query) => query.table === "pilot_pos_links", change);
      return row?.status === "available" ? row.candidates.filter((item) => item.kind === "void_or_refund" && item.evidenceIds.length === 2).length : null;
    };
    expect(await lines(() => {})).toBe(2);
    expect(await lines((late) => { late.refund(at(18, "20:00"), WINE, 150); })).toBe(1);
  });

  it("does not compare against a count that was undone while the records were read", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.count(9, at(18, "23:00"), [{ lot: 1, after: 5 }]).count(10, at(19, "23:00"), [{ lot: 1, before: 5, after: 3 }])
      .count(11, at(20, "23:00"), [{ lot: 1, before: 3, after: 3 }]).proposal(9).proposal(10).proposal(11);
    const undone = week.tables()[UNDONE_LIST_RPC].data as Row[];
    const row = await readDuring(week, (query) => query.table === "stock_lots", () => {
      Object.assign(undone[1], { undoState: "undone", undoResult: { sessionId: "00000000-0000-4000-8000-000000000099" } });
    });
    expect(row?.window).toMatchObject({ openingAt: at(18, "23:00"), cutoff: at(20, "23:00") });
  });

  it("no longer trusts a count that newer ones pushed off the full undo list during the read", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(20, "23:00"), [{ lot: 1, before: 5, after: 3 }]).proposal(11);
    for (let n = 0; n < 98; n += 1) week.proposal(7_000 + n);
    week.proposal(10);
    // Begun and committed during the read: the list now ends before the opening count, whose undo it can't show.
    const row = await readDuring(week, (query) => query.table === "stock_lots", (_late, now) => {
      const list = now[UNDONE_LIST_RPC].data as Row[];
      list.unshift({ ...list[0], result: { sessionId: id(7_099) } });
      list.pop();
    });
    expect(row).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/cannot be confirmed that these counts still stand/) });
  });
});

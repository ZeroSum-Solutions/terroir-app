import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow } from "./index";
import { id, SCOPE, stubDb, type RecordedQuery, type StubOptions, type TableMap } from "./live-window.fixtures.test-helper";
import { at, BAR, CELLAR, rowFor, venueWeek } from "./live-window.scenario.test-helper";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");
const WINE = 300, BOTTLE = 60;
type Row = Record<string, unknown>;
const read = (tables: TableMap, options: StubOptions = {}) => readLiveReconciliationWindow(stubDb(tables, options).client, SCOPE, {}, NOW);
const rowsOf = (tables: TableMap, name: string) => tables[name].data as Row[];
/** Runs `change` before the nth answer from one table. */
const during = (table: string, nth: number, change: (tables: TableMap) => void, only: (query: RecordedQuery) => boolean = () => true) => {
  let seen = 0;
  return (query: RecordedQuery, tables: TableMap) => {
    if (query.table === table && only(query) && ++seen === nth) change(tables);
  };
};
/** Two nights that agree, both without the single bottle of lot 2 in the bar. */
const missedBottle = () => {
  const week = venueWeek();
  week.lot(1, WINE, at(1, "10:00"), 5);
  const receive = week.lot(2, WINE, at(1, "10:00"), 1);
  week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
  return { week, receive };
};
const LEFT_OUT = { status: "unavailable", variance: null, message: expect.stringMatching(/a count left out/) };

describe("stock that changes while it is read", () => {
  it("still shows the missed bottle when another one was found between the two reads", async () => {
    const tables = missedBottle().week.tables();
    const beforeAnswer = during("stock_cellar", 2, (now) => {
      rowsOf(now, "physical_stock_events").push({
        id: id(900_001), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, operation_id: id(900_002), bottle_id: null, lot_id: id(2),
        custody_location_id: id(CELLAR), event_kind: "sealed_count", before_state: { packageCount: 1 }, after_state: { packageCount: 2 },
        occurred_at: at(21, "12:00"), reverses_event_id: null,
      });
      now.stock_cellar.data = rowsOf(now, "stock_cellar").map((row) => (row.lot_id === id(2) ? { ...row, package_count: 2 } : row));
    });
    expect(rowFor(await read(tables, { beforeAnswer }), WINE)).toMatchObject(LEFT_OUT);
  });

  it("still shows the missed bottle when its delivery was taken back during the read", async () => {
    const { week, receive } = missedBottle();
    const beforeAnswer = during("stock_cellar", 1, (now) => {
      rowsOf(now, "stock_movements").push({
        id: id(900_001), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, receipt_id: receive.receipt, kind: "reverse",
        occurred_at: at(21, "12:00"), reverses_movement_id: receive.movement,
      });
      now.stock_cellar.data = rowsOf(now, "stock_cellar").filter((row) => row.lot_id !== id(2));
    });
    expect(rowFor(await read(week.tables(), { beforeAnswer }), WINE)).toMatchObject(LEFT_OUT);
  });

  it("sees a delivery saved while the deliveries were being read", async () => {
    const quiet = venueWeek(), late = venueWeek();
    quiet.lot(1, WINE, at(1, "10:00"), 5);
    quiet.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    late.lot(2, WINE, at(20, "12:00"), 6);
    const saved = late.tables();
    const beforeAnswer = during("stock_movements", 1, (now) => {
      for (const table of ["stock_lots", "stock_movements"]) rowsOf(now, table).push(...rowsOf(saved, table).map((row) => ({ ...row, id: String(row.id).replace("0000001", "0000009") })));
      rowsOf(now, "stock_cellar").push({ owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, lot_id: id(2), custody_location_id: id(CELLAR), package_count: 6 });
    });
    expect(rowFor(await read(quiet.tables(), { beforeAnswer }), WINE)).toMatchObject({ status: "unavailable", variance: null });
  });

  it("refuses the read when deliveries never stand still", async () => {
    let n = 900_000;
    const beforeAnswer = (query: RecordedQuery, now: TableMap) => {
      if (query.table !== "stock_cellar") return;
      rowsOf(now, "stock_movements").push({
        id: id(n++), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, receipt_id: id(n), kind: "receive",
        occurred_at: at(21, "12:00"), reverses_movement_id: null,
      });
    };
    await expect(read(missedBottle().week.tables(), { beforeAnswer })).rejects.toMatchObject({ code: "reconciliation_records_changed" });
  });
});

describe("a stock page filled by one lot", () => {
  it("goes on to the next lot, whatever the server's page limit", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 7);
    week.lot(2, WINE, at(1, "10:00"), 6);
    const spots = Array.from({ length: 7 }, (_, n) => ({ lot: 1, place: BAR + n, after: 1 }));
    week.count(10, at(19, "23:00"), spots).count(11, at(20, "23:00"), spots);
    const tables = week.tables();
    const cell = (lot: number, place: number, count: number) =>
      ({ owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, lot_id: id(lot), custody_location_id: id(place), package_count: count });
    tables.stock_cellar = { data: [...spots.map((spot) => cell(1, spot.place, 1)), cell(2, CELLAR, 6)], error: null };
    for (const rowCap of [1, 3, 7, 1000]) expect(rowFor(await read(tables, { rowCap }), WINE)).toMatchObject(LEFT_OUT);
  });

  it("reads every place of one lot when a page ends inside it", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 7);
    const spots = Array.from({ length: 6 }, (_, n) => ({ lot: 1, place: BAR + n, after: 1 }));
    week.count(10, at(19, "23:00"), spots).count(11, at(20, "23:00"), spots);
    const tables = week.tables();
    tables.stock_cellar = {
      data: Array.from({ length: 7 }, (_, n) => ({
        owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, lot_id: id(1), custody_location_id: id(BAR + n), package_count: 1,
      })), error: null,
    };
    for (const rowCap of [1, 3, 6, 1000]) expect(rowFor(await read(tables, { rowCap }), WINE)).toMatchObject(LEFT_OUT);
  });
});

describe("rows added while pages are read", () => {
  const busy = () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 1);
    week.service("open", at(2, "12:00"), 1, BOTTLE, 750, 750).count(10, at(19, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 750 }]);
    // Every sale carries the same instant, so only their ids tell them apart at a page's edge.
    for (let n = 0; n < 7; n += 1) week.sale(at(20, "20:00"), WINE, 50);
    return week.count(11, at(20, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 100 }]);
  };
  const added = (n: number, source: string): Row => ({
    id: id(n), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, package_id: id(WINE), source_system: "synthetic_csv_v2",
    source_event_id: source, source_revision: "r1", quantity_ml: 150, financial_status: "sale", occurred_at: at(20, "20:00"),
    recorded_at: at(21, "20:00"), source_ref: "Check", provenance: "synthetic",
  });

  it("keeps every row of one instant across page edges", async () => {
    for (const rowCap of [1, 2, 3, 6, 7]) expect(rowFor(await read(busy().tables(), { rowCap }), WINE)).toMatchObject({ expected: 400 });
  });

  it("counts a sale added behind the cursor and one added ahead of it", async () => {
    const beforeAnswer = during("pilot_pos_observations", 2, (now) => rowsOf(now, "pilot_pos_observations").push(added(5, "late-1"), added(990_000, "late-2")));
    expect(rowFor(await read(busy().tables(), { rowCap: 3, beforeAnswer }), WINE)).toMatchObject({ expected: 100 });
  });

  it("refuses a table that never stands still", async () => {
    let n = 5;
    const beforeAnswer = (query: RecordedQuery, now: TableMap) => {
      if (query.table === "pilot_pos_observations" && !query.head) rowsOf(now, "pilot_pos_observations").push(added(n, `late-${n++}`));
    };
    await expect(read(busy().tables(), { rowCap: 3, beforeAnswer })).rejects.toMatchObject({ code: "reconciliation_records_changed" });
  });
});

describe("lookups by id on a server with a low page limit", () => {
  it("finds every committed count, original and undo", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 1);
    week.service("open", at(1, "12:00"), 1, BOTTLE, 750, 750);
    for (let n = 0; n < 70; n += 1) week.count(1000 + n, `2026-12-${String(2 + Math.floor(n / 24)).padStart(2, "0")}T${String(n % 24).padStart(2, "0")}:00:00.000000Z`, [{ lot: 1, bottle: BOTTLE, after: 750 }]);
    week.service("pour", at(19, "20:00"), 1, BOTTLE, 750, 600).count(2000, at(19, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 600 }])
      .takeBack(at(20, "12:00"), BOTTLE).count(2001, at(20, "23:00"), [{ lot: 1, bottle: BOTTLE, after: 750 }]);
    const tables = week.tables();
    const whole = await read(tables);
    expect(rowFor(whole, WINE)).toMatchObject({ window: { openingAt: at(19, "23:00"), cutoff: at(20, "23:00") } });
    expect(await read(tables, { rowCap: 7 })).toEqual(whole);
  });
});

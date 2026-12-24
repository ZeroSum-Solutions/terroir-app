import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow, type LiveReconciliationParams } from "./index";
import { id, SCOPE, stubDb, type TableMap } from "./live-window.fixtures.test-helper";
import { at, BAR, CELLAR, rowFor, venueWeek } from "./live-window.scenario.test-helper";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");
const WINE = 300;
const OTHER = 301;
const NIGHTS = [18, 19, 20] as const;
type Week = ReturnType<typeof venueWeek>;
const readTables = (tables: TableMap, params: LiveReconciliationParams = {}) =>
  readLiveReconciliationWindow(stubDb(tables).client, SCOPE, params, NOW);
const read = (week: Week, params: LiveReconciliationParams = {}) => readTables(week.tables(), params);
const MISSED = { status: "unavailable", variance: null, message: expect.stringMatching(/a count left out/) };

/** Opens and closes every bottle of a lot on one day. */
function sellThrough(week: Week, lot: number, bottles: readonly number[], day: number) {
  bottles.forEach((bottle, i) => {
    week.service("open", at(day, `18:0${i}`), lot, bottle, 750, 750)
      .service("pour", at(day, `19:0${i}`), lot, bottle, 750, 0)
      .service("close", at(day, `20:0${i}`), lot, bottle, 0, 0);
  });
}

describe("stock that both counts left out", () => {
  it("refuses a wine whose delivery was never counted, on every night and not only the first", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(19, "10:00"), 6);
    NIGHTS.forEach((day, i) => week.count(10 + i, at(day, "23:00"), [{ lot: 1, after: 5 }]));
    expect(rowFor(await read(week), WINE)).toMatchObject(MISSED);
    expect(rowFor(await read(week, { cutoff: at(19, "23:00") }), WINE)).toMatchObject({ status: "unavailable" });
  });

  it.each([["no sale", false], ["one sale", true]])("refuses a lot counted once and then missed twice, with %s", async (_, sold) => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 3);
    week.count(10, at(18, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, after: 3 }])
      .count(11, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(12, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    if (sold) week.sale(at(20, "20:00"), WINE, 750);
    expect(rowFor(await read(week), WINE)).toMatchObject(MISSED);
  });

  it("refuses a lot when only one of its two places was counted", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 2);
    week.count(10, at(18, "18:00"), [{ lot: 1, after: 2 }]).move(at(18, "19:00"), 1, 50, CELLAR, BAR)
      .count(11, at(18, "23:00"), [{ lot: 1, place: BAR, after: 1 }]).count(12, at(19, "23:00"), [{ lot: 1, place: BAR, after: 1 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(MISSED);
  });

  it("refuses an open bottle that both counts left out", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 1);
    week.service("open", at(10, "18:00"), 2, 60, 750, 750)
      .count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(MISSED);
  });

  it("refuses a lot sold through between two counts that both left it out", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 2);
    week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]);
    sellThrough(week, 2, [60, 61], 20);
    week.count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", variance: null });
  });

  it("compares a wine whose older lot was sold through, long ago or after the counts", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 2);
    sellThrough(week, 2, [60, 61], 3);
    week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", variance: 0 });

    // Sold through only after both counts: it was still here when they missed it.
    const later = venueWeek();
    later.lot(1, WINE, at(1, "10:00"), 5);
    later.lot(2, WINE, at(1, "10:00"), 2);
    later.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    sellThrough(later, 2, [60, 61], 21);
    expect(rowFor(await read(later), WINE)).toMatchObject(MISSED);
  });

  it("compares a wine whose older lot an earlier count found gone", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 3);
    week.count(10, at(18, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, before: 3, after: 0 }])
      .count(11, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(12, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", variance: 0 });
  });

  describe("while service goes on during the read", () => {
    /** Lot 2 stands at the cellar and the bar, and both counts miss the bar. `during` runs after each read of today's stock. */
    function busy(during: (week: Week, readings: number) => void) {
      const week = venueWeek();
      week.lot(1, WINE, at(1, "10:00"), 5);
      week.lot(2, WINE, at(1, "10:00"), 3);
      week.move(at(2, "10:00"), 2, 70, CELLAR, BAR);
      for (const [n, day] of [[10, 19], [11, 20]]) week.count(n, at(day, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, after: 2 }]);
      let readings = 0, reading = false;
      // Every query sees the venue as it is when that query begins. The change lands once today's stock has been read.
      const from = (table: string) => {
        if (reading && table === "physical_stock_events") { reading = false; during(week, readings += 1); }
        if (table === "stock_cellar") reading = true;
        return stubDb(week.tables()).client.from(table);
      };
      const client = new Proxy(stubDb(week.tables()).client, { get: (target, key) => (key === "from" ? from : Reflect.get(target, key)) });
      return readLiveReconciliationWindow(client, SCOPE, {}, NOW).then((view) => rowFor(view, WINE));
    }

    it("still sees a missed place when a bottle is moved there in between", async () => {
      const row = await busy((week, n) => { if (n === 1) week.move(at(21, "10:00"), 2, 71, CELLAR, BAR); });
      expect(row).toMatchObject(MISSED);
    });

    it("still sees a missed place when a count begun before closing is recorded there just before today's stock is read", async () => {
      const week = venueWeek();
      week.lot(1, WINE, at(1, "10:00"), 5);
      week.lot(2, WINE, at(1, "10:00"), 3);
      week.move(at(2, "10:00"), 2, 70, CELLAR, BAR);
      for (const [n, day] of [[10, 19], [11, 20]]) week.count(n, at(day, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, after: 2 }]);
      let recorded = false;
      const from = (table: string) => {
        if (table === "stock_cellar" && !recorded) {
          recorded = true;
          week.count(12, at(20, "12:00"), [{ lot: 2, place: BAR, before: 1, after: 0 }], at(21, "10:00"));
        }
        return stubDb(week.tables()).client.from(table);
      };
      const client = new Proxy(stubDb(week.tables()).client, { get: (target, key) => (key === "from" ? from : Reflect.get(target, key)) });
      const row = rowFor(await readLiveReconciliationWindow(client, SCOPE, {}, NOW), WINE);
      expect(recorded).toBe(true);
      expect(row).toMatchObject(MISSED);
    });

    it("says it cannot tell when a delivery both counts missed is taken back after the deliveries were read", async () => {
      const week = venueWeek(), missed = week.lot(2, WINE, at(1, "10:00"), 6);
      week.lot(1, WINE, at(1, "10:00"), 5);
      for (const [n, day] of [[10, 19], [11, 20]]) week.count(n, at(day, "23:00"), [{ lot: 1, after: 5 }]);
      let reversed = false;
      const from = (table: string) => {
        if (table === "stock_cellar" && !reversed) { reversed = true; week.reverse(missed, at(21, "10:00")); }
        return stubDb(week.tables()).client.from(table);
      };
      const client = new Proxy(stubDb(week.tables()).client, { get: (target, key) => (key === "from" ? from : Reflect.get(target, key)) });
      const row = rowFor(await readLiveReconciliationWindow(client, SCOPE, {}, NOW), WINE);
      expect(reversed).toBe(true);
      expect(row).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/Too much has changed/) });
    });

    it("says it cannot tell when stock never stands still", async () => {
      const row = await busy((week, n) => { week.move(at(21, `10:${10 + n}`), 2, 71, n % 2 ? CELLAR : BAR, n % 2 ? BAR : CELLAR); });
      expect(row).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/Too much has changed/) });
    });
  });

  it("says it cannot tell, instead of zero, when today's stock cannot be read whole", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.count(10, at(19, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(20, "23:00"), [{ lot: 1, after: 5 }]);
    const cellar = Array.from({ length: 10_001 }, (_, i) => ({
      lot_id: id(200_000 + i), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, custody_location_id: id(CELLAR), package_count: 1,
    }));
    const view = await readTables({ ...week.tables(), stock_cellar: { data: cellar, error: null } });
    expect(rowFor(view, WINE)).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/Too much has changed/) });
  });
});

describe("a night counted in two parts with a change between them", () => {
  const splitNight = () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 1);
    return week.count(10, at(18, "18:00"), [{ lot: 1, after: 1 }]).move(at(18, "19:00"), 1, 50, CELLAR, BAR)
      .count(11, at(18, "23:00"), [{ lot: 1, place: BAR, after: 1 }]);
  };

  it("does not spoil the next night, when the last part covered everything", async () => {
    const week = splitNight().count(12, at(19, "23:00"), [{ lot: 1, place: BAR, after: 1 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", variance: 0, window: { openingAt: at(18, "23:00") } });
  });

  it("still refuses the next night when the last part left stock out", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 2);
    week.count(10, at(18, "20:00"), [{ lot: 1, after: 5 }]).sale(at(18, "21:00"), WINE, 150)
      .count(11, at(18, "23:00"), [{ lot: 2, after: 2 }]).count(12, at(19, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, after: 2 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", variance: null });
  });

  it("is refused when its two parts are named as the opening and closing counts", async () => {
    const view = await read(splitNight(), { openingAt: at(18, "18:00"), cutoff: at(18, "23:00") });
    expect(rowFor(view, WINE)).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/more than one part/) });
  });

  it("cites every part with its own time and quantity", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, WINE, at(1, "10:00"), 2);
    week.count(10, at(18, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, after: 2 }])
      .count(11, at(19, "22:00"), [{ lot: 1, after: 5 }]).count(12, at(19, "23:00"), [{ lot: 2, after: 2 }]);
    const row = rowFor(await read(week), WINE)!;
    expect(row.status).toBe("available");
    expect(row.citations.map(({ occurredAt, detail }) => [occurredAt, detail]).sort()).toEqual([
      [at(19, "22:00"), "5 sealed"], [at(19, "23:00"), "2 sealed"],
    ]);
  });
});

describe("a delivery after a wine's own last count", () => {
  const otherCounted = () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(2, OTHER, at(1, "10:00"), 4);
    week.lot(3, WINE, at(20, "12:00"), 3);
    return week.count(10, at(18, "23:00"), [{ lot: 1, after: 5 }, { lot: 2, after: 4 }]).count(11, at(19, "23:00"), [{ lot: 1, after: 5 }]);
  };

  it("is named on the wine's row, and the report is partial", async () => {
    const view = await read(otherCounted().count(12, at(20, "23:00"), [{ lot: 2, after: 4 }]));
    expect(rowFor(view, WINE)).toMatchObject({ status: "available", variance: 0, note: expect.stringMatching(/has not been counted/) });
    expect(rowFor(view, OTHER)).not.toHaveProperty("note");
    expect(view).toMatchObject({ status: "partial", unavailableReason: expect.stringMatching(/delivery after its last count/) });
  });

  it("is not named once it was used up", async () => {
    const week = otherCounted();
    sellThrough(week, 3, [70, 71, 72], 20);
    const view = await read(week.count(12, at(20, "23:00"), [{ lot: 2, after: 4 }]));
    expect(view.status).toBe("available");
    expect(rowFor(view, WINE)).not.toHaveProperty("note");
  });

  it("is listed for a named opening at which no counted wine was counted", async () => {
    const week = venueWeek();
    week.lot(2, OTHER, at(1, "10:00"), 4);
    week.lot(3, WINE, at(20, "12:00"), 3);
    week.count(12, at(20, "23:00"), [{ lot: 2, after: 4 }]);
    const view = await read(week, { openingAt: at(20, "08:00"), cutoff: at(20, "23:00") });
    expect(rowFor(view, WINE)).toMatchObject({ status: "unavailable", counted: null, message: expect.stringMatching(/no count has covered/) });
  });
});

describe("a wine used up before it was ever counted", () => {
  const restocked = () => {
    const week = venueWeek();
    week.lot(1, WINE, at(2, "10:00"), 1);
    week.lot(2, OTHER, at(1, "10:00"), 4);
    sellThrough(week, 1, [60], 5);
    week.lot(3, WINE, at(20, "12:00"), 6);
    return week.count(10, at(19, "23:00"), [{ lot: 2, after: 4 }]).count(11, at(20, "23:00"), [{ lot: 2, after: 4 }, { lot: 3, after: 6 }]);
  };

  it("opens at zero when it is delivered again and counted", async () => {
    expect(rowFor(await read(restocked()), WINE)).toMatchObject({
      status: "available", openingMl: 0, variance: 0, window: { openingBasis: "first_delivery", openingAt: at(19, "23:00") },
    });
  });

  it("says why it is refused when the records cannot be read whole", async () => {
    const cellar = Array.from({ length: 10_001 }, (_, i) => ({
      lot_id: id(200_000 + i), owner_tenant_id: SCOPE.tenantId, venue_id: SCOPE.venueId, custody_location_id: id(CELLAR), package_count: 1,
    }));
    const view = await readTables({ ...restocked().tables(), stock_cellar: { data: cellar, error: null } });
    expect(rowFor(view, WINE)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/too much has changed since to check/) });
  });
});

describe("a refused report", () => {
  it("never opens after it closes", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.count(10, at(17, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(18, "23:00"), [{ lot: 1, after: 5 }]);
    for (const params of [
      { packageId: id(999), openingAt: at(21, "10:00") }, { cutoff: at(16, "10:00") }, { openingAt: at(21, "10:00") },
    ]) {
      const view = await read(week, params);
      expect(view.status).toBe("unavailable");
      expect(view.openingAt <= view.cutoff, JSON.stringify([view.openingAt, view.cutoff])).toBe(true);
    }
  });
});

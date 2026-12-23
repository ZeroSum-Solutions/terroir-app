import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow, type LiveReconciliationParams } from "./index";
import { id, SCOPE, stubDb, UNDONE_LIST_RPC } from "./live-window.fixtures.test-helper";
import { at, rowFor, venueWeek } from "./live-window.scenario.test-helper";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");
type Week = ReturnType<typeof venueWeek>;
const readTables = (tables: ReturnType<Week["tables"]>, params: LiveReconciliationParams = {}) =>
  readLiveReconciliationWindow(stubDb(tables).client, SCOPE, params, NOW);
const read = (week: Week, params: LiveReconciliationParams = {}) => readTables(week.tables(), params);
const A = 300;
const B = 301;

/** Lots 1 and 2 of wines A and B, both received long before. */
function twoWines() {
  const week = venueWeek();
  week.lot(1, A, at(1, "10:00"), 20);
  week.lot(2, B, at(1, "10:00"), 20);
  return week;
}

/** Each night part 1 counts wine A and part 2 counts wine B. */
function twoPartNights() {
  return twoWines()
    .count(10, at(19, "23:00"), [{ lot: 1, after: 10 }]).count(11, at(19, "23:30"), [{ lot: 2, after: 8 }])
    .count(12, at(20, "23:00"), [{ lot: 1, after: 9 }]).count(13, at(20, "23:30"), [{ lot: 2, after: 8 }]);
}

describe("each wine's own two counts", () => {
  it("reconciles both parts of a count taken on two nights", async () => {
    const view = await read(twoPartNights());
    expect(view).toMatchObject({ status: "available", openingAt: at(19, "23:00"), cutoff: at(20, "23:30"), result: null });
    expect(view.inputSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(rowFor(view, A)).toMatchObject({
      variance: -750, window: { openingAt: at(19, "23:00"), cutoff: at(20, "23:00"), openingBasis: "count", openingSessionIds: [id(10)], closingSessionIds: [id(12)] },
    });
    expect(rowFor(view, B)).toMatchObject({
      variance: 0, window: { openingAt: at(19, "23:30"), cutoff: at(20, "23:30"), openingSessionIds: [id(11)], closingSessionIds: [id(13)] },
    });
  });

  it("reconciles every wine of a 150-line venue counted twice in two parts", async () => {
    const week = venueWeek();
    const wines = Array.from({ length: 150 }, (_, i) => i);
    for (const i of wines) week.lot(1000 + i, 2000 + i, at(1, "10:00"), 12);
    const part = (from: number, to: number) => wines.slice(from, to).map((i) => ({ lot: 1000 + i, after: 5 }));
    week.count(10, at(19, "23:00"), part(0, 100)).count(11, at(19, "23:40"), part(100, 150));
    week.count(12, at(20, "23:00"), part(0, 100)).count(13, at(20, "23:40"), part(100, 150));
    const view = await read(week);
    expect(view.status).toBe("available");
    expect(view.packages).toHaveLength(150);
    expect(view.packages.every((row) => row.status === "available" && row.variance === 0)).toBe(true);
  });

  it("adds a wine's open bottle in one part to its sealed bottles in the other", async () => {
    const week = twoWines();
    week.service("open", at(18, "20:00"), 1, 51, 750, 750);
    week.count(10, at(19, "23:00"), [{ lot: 1, bottle: 51, after: 600 }]).count(11, at(19, "23:30"), [{ lot: 1, after: 10 }]);
    week.service("pour", at(20, "20:00"), 1, 51, 600, 450);
    week.count(12, at(20, "23:00"), [{ lot: 1, bottle: 51, after: 450 }]).count(13, at(20, "23:30"), [{ lot: 1, after: 10 }]);
    const row = rowFor(await read(week), A);
    expect(row).toMatchObject({
      status: "available", openingMl: 8100, expected: 8100, counted: 7950, variance: -150, unexplained: 0, // the recorded pour explains it
      window: { openingAt: at(19, "23:30"), cutoff: at(20, "23:30"), openingSessionIds: [id(10), id(11)], closingSessionIds: [id(12), id(13)] },
    });
    expect(row?.count?.eventIds).toHaveLength(2);
  });

  it("does not add two parts when the wine was poured between them, and says why", async () => {
    const week = twoWines();
    week.count(10, at(19, "23:00"), [{ lot: 1, bottle: 51, after: 600 }, { lot: 1, after: 10 }]);
    week.count(11, at(20, "23:00"), [{ lot: 1, bottle: 51, after: 600 }]);
    week.service("pour", at(20, "23:10"), 1, 51, 600, 450);
    week.count(12, at(20, "23:30"), [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), A)).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/more than one part.*changed between/i) });
  });

  it("does not add two parts when a sale was rung up between them", async () => {
    const week = twoWines();
    week.count(10, at(19, "23:00"), [{ lot: 1, bottle: 51, after: 600 }, { lot: 1, after: 10 }]);
    week.count(11, at(20, "23:00"), [{ lot: 1, bottle: 51, after: 600 }]).sale(at(20, "23:10"), A, 150);
    week.count(12, at(20, "23:30"), [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), A)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/more than one part/i) });
  });

  it("keeps the wines of a part that was not recounted on their own earlier counts", async () => {
    const week = twoWines()
      .count(10, at(18, "23:00"), [{ lot: 1, after: 10 }]).count(11, at(18, "23:30"), [{ lot: 2, after: 8 }])
      .count(12, at(19, "23:00"), [{ lot: 1, after: 10 }]).count(13, at(19, "23:30"), [{ lot: 2, after: 7 }])
      .count(14, at(20, "23:00"), [{ lot: 1, after: 9 }]);
    const view = await read(week);
    expect(rowFor(view, A)).toMatchObject({ variance: -750, window: { closingSessionIds: [id(14)], openingSessionIds: [id(12)] } });
    expect(rowFor(view, B)).toMatchObject({ variance: -750, window: { closingSessionIds: [id(13)], openingSessionIds: [id(11)] } });
  });

  it("says the opening count is missing for a part that was counted only once", async () => {
    const week = twoWines()
      .count(10, at(19, "23:00"), [{ lot: 1, after: 10 }])
      .count(12, at(20, "23:00"), [{ lot: 1, after: 10 }]).count(13, at(20, "23:30"), [{ lot: 2, after: 8 }]);
    const view = await read(week);
    expect(view.status).toBe("partial");
    expect(rowFor(view, A)).toMatchObject({ status: "available", variance: 0 });
    expect(rowFor(view, B)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/opening count is missing/i), window: { openingAt: null } });
  });

  it("refuses a partial newest count instead of quietly using the older complete one", async () => {
    const week = twoWines();
    week.lot(3, A, at(2, "10:00"), 5);
    for (const [session, day] of [[10, 18], [11, 19]] as const) week.count(session, at(day, "23:00"), [{ lot: 1, after: 10 }, { lot: 3, after: 5 }]);
    week.count(12, at(20, "23:00"), [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), A)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/different bottles\/lots/i) });
  });

  it("walks back past many counts of other wines to find this wine's opening", async () => {
    const week = twoWines().count(10, at(10, "12:00"), [{ lot: 1, after: 10 }]);
    for (let i = 0; i < 30; i++) week.count(100 + i, at(11 + Math.floor(i / 4), `${String(10 + (i % 4)).padStart(2, "0")}:00`), [{ lot: 2, after: 8 }]);
    week.count(200, at(20, "23:00"), [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), A)).toMatchObject({ status: "available", variance: 0, window: { openingSessionIds: [id(10)] } });
  });

  it("returns the same row with a packageId filter as in the full read", async () => {
    const full = await read(twoPartNights());
    for (const wine of [A, B]) {
      const filtered = await read(twoPartNights(), { packageId: id(wine) });
      expect(filtered.packages).toEqual([rowFor(full, wine)]);
      expect(filtered.cutoff).toBe(rowFor(full, wine)!.window!.cutoff);
      expect(filtered.inputSha256).toBe(full.inputSha256);
    }
  });

  it("changes the input hash when a wine is compared between different counts", async () => {
    const tables = twoPartNights().tables();
    const renamed = JSON.parse(JSON.stringify(tables).replaceAll(id(10), id(99))) as typeof tables;
    const [first, again, other] = [await readTables(tables), await readTables(tables), await readTables(renamed)];
    expect(again.inputSha256).toBe(first.inputSha256);
    expect(other.packages.map((row) => row.variance)).toEqual(first.packages.map((row) => row.variance));
    expect(other.inputSha256).not.toBe(first.inputSha256);
  });
});

describe("undone counts", () => {
  /** A good pair, then a mistaken count and the session that reversed it. */
  const mistaken = () => twoWines()
    .count(10, at(19, "23:00"), [{ lot: 1, after: 10 }]).count(11, at(20, "23:00"), [{ lot: 1, after: 9 }]);

  it("returns the earlier comparison after a count is undone", async () => {
    const before = await read(mistaken());
    const week = mistaken().count(12, at(20, "23:10"), [{ lot: 1, after: 2 }]).count(13, at(20, "23:20"), [{ lot: 1, after: 9 }]);
    week.proposal(12, 13);
    const after = await read(week);
    expect(after.packages.map(({ variance, window }) => ({ variance, window }))).toEqual(before.packages.map(({ variance, window }) => ({ variance, window })));
    expect(rowFor(after, A)).toMatchObject({ variance: -750, window: { openingSessionIds: [id(10)], closingSessionIds: [id(11)] } });
  });

  it("leaves out two undone counts and both sessions that reversed them", async () => {
    const week = mistaken()
      .count(12, at(20, "23:10"), [{ lot: 1, after: 2 }]).count(13, at(20, "23:20"), [{ lot: 1, after: 9 }])
      .count(14, at(20, "23:30"), [{ lot: 1, after: 3 }]).count(15, at(20, "23:40"), [{ lot: 1, after: 9 }]);
    week.proposal(12, 13).proposal(14, 15);
    expect(rowFor(await read(week), A)).toMatchObject({ variance: -750, window: { openingSessionIds: [id(10)], closingSessionIds: [id(11)] } });
  });

  it("says so when every count was undone or the named one was", async () => {
    const week = mistaken();
    week.proposal(10, 11);
    expect(await read(week)).toMatchObject({ status: "unavailable", unavailableReason: expect.stringMatching(/undone/i) });
    const named = mistaken().count(12, at(20, "23:10"), [{ lot: 1, after: 2 }]).count(13, at(20, "23:20"), [{ lot: 1, after: 9 }]);
    named.proposal(12, 13);
    expect(await read(named, { closingSessionId: id(12) })).toMatchObject({ status: "unavailable", cutoff: at(20, "23:10"), unavailableReason: expect.stringMatching(/undone/i) });
  });

  it.each([
    ["no answer", { data: null, error: null }],
    ["an error", { data: null, error: { message: "denied" } }],
    ["an undone row without its sessions", { data: [{ kind: "count.commit", undoState: "undone", result: null, undoResult: null }], error: null }],
  ])("never compares counts when the undo list gives %s", async (_name, answer) => {
    await expect(readTables({ ...mistaken().tables(), [UNDONE_LIST_RPC]: answer })).rejects.toMatchObject({ code: "reconciliation_read_unavailable" });
  });

  it("does not read an empty undo list as nothing undone when the caller may not see counts", async () => {
    const grant = { actor_id: SCOPE.actorId, tenant_id: SCOPE.tenantId, tenant_kind: "business", scope_kind: "venue", revoked_at: null };
    for (const row of [{ ...grant, venue_id: SCOPE.venueId, can_view_catalog: false }, { ...grant, venue_id: id(98), can_view_catalog: true }]) {
      await expect(readTables({ ...mistaken().tables(), scope_grants: { data: [row], error: null } }))
        .rejects.toMatchObject({ code: "reconciliation_read_unavailable" });
    }
  });

  it("trusts only counts the undo list shows as standing once that list is full", async () => {
    const full = (known: number[]) => {
      const week = mistaken();
      for (const session of known) week.proposal(session);
      for (let i = known.length; i < 100; i++) week.proposal(null);
      return week;
    };
    expect(rowFor(await read(full([10, 11])), A)).toMatchObject({ status: "available", variance: -750 });
    expect(rowFor(await read(full([11])), A)).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/cannot be confirmed/i) });
  });
});

describe("a named past closing count", () => {
  it("reads the venue as of that count, with its other parts", async () => {
    const week = twoPartNights().count(14, at(21, "23:00"), [{ lot: 1, after: 1 }]);
    const view = await read(week, { closingSessionId: id(13) });
    expect(view).toMatchObject({ windowSource: "explicit_params", status: "available", cutoff: at(20, "23:30") });
    expect(rowFor(view, A)).toMatchObject({ variance: -750, window: { closingSessionIds: [id(12)] } });
    expect(rowFor(view, B)).toMatchObject({ variance: 0 });
  });

  it("refuses a session of another venue without reading its stock", async () => {
    const db = stubDb(twoPartNights().tables());
    await expect(readLiveReconciliationWindow(db.client, SCOPE, { closingSessionId: id(999) }, NOW))
      .rejects.toMatchObject({ code: "reconciliation_session_unknown" });
    expect(db.queried).not.toContain("physical_stock_events");
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("compares exactly the two counts named by openingAt and cutoff", async () => {
    const week = twoPartNights().count(14, at(21, "23:00"), [{ lot: 1, after: 7 }]);
    const view = await read(week, { openingAt: at(19, "23:00"), cutoff: at(21, "23:00") });
    expect(view.packages).toHaveLength(1);
    expect(rowFor(view, A)).toMatchObject({ variance: -2250, window: { openingSessionIds: [id(10)], closingSessionIds: [id(14)] } });
  });
});

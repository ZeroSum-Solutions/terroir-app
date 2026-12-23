import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow } from "./index";
import { id, SCOPE, stubDb } from "./live-window.fixtures.test-helper";
import { at, BAR, CELLAR, rowFor, venueWeek } from "./live-window.scenario.test-helper";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");
const WINE = 300;
const OPENED = at(20, "16:00");
const CLOSED = at(20, "23:30");
const read = (week: ReturnType<typeof venueWeek>, params = {}) =>
  readLiveReconciliationWindow(stubDb(week.tables()).client, SCOPE, params, NOW);

/** One wine with 10 bottles of an old lot counted at opening. */
function restockable() {
  const week = venueWeek();
  week.lot(1, WINE, at(1, "10:00"), 12);
  return week.count(10, OPENED, [{ lot: 1, after: 10 }]);
}

describe("variance after a delivery", () => {
  it("reconciles a wine restocked between counts to exactly zero", async () => {
    const week = restockable();
    week.lot(2, WINE, at(20, "18:00"), 6);
    week.count(11, CLOSED, [{ lot: 1, after: 10 }, { lot: 2, after: 6 }]);
    const view = await read(week);
    expect(view.status).toBe("available");
    expect(rowFor(view, WINE)).toMatchObject({ status: "available", openingMl: 7500, expected: 12_000, counted: 12_000, variance: 0 });
  });

  it("reports two bottles missing after a delivery as exactly two bottles", async () => {
    const week = restockable();
    week.lot(2, WINE, at(20, "18:00"), 6);
    week.count(11, CLOSED, [{ lot: 1, after: 10 }, { lot: 2, before: 6, after: 4 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", variance: -1500, unexplained: -1500 });
  });

  it("opens a wine first received between the counts at zero, not as missing", async () => {
    const week = venueWeek();
    week.lot(1, 301, at(1, "10:00"), 4);
    week.lot(2, WINE, at(20, "18:00"), 6);
    week.count(10, OPENED, [{ lot: 1, after: 4 }]);
    week.count(11, CLOSED, [{ lot: 1, after: 4 }, { lot: 2, after: 6 }]);
    const view = await read(week);
    expect(view.status).toBe("available");
    expect(rowFor(view, WINE)).toMatchObject({
      openingMl: 0, expected: 4500, counted: 4500, variance: 0,
      window: { openingAt: OPENED, cutoff: CLOSED, openingBasis: "first_delivery", openingSessionIds: [], closingSessionIds: [id(11)] },
    });
  });

  it("follows a new wine's bottle that was opened and poured", async () => {
    const week = venueWeek();
    week.lot(1, 301, at(1, "10:00"), 4);
    week.lot(2, WINE, at(20, "18:00"), 6);
    week.count(10, OPENED, [{ lot: 1, after: 4 }]);
    week.service("open", at(20, "19:00"), 2, 51, 750, 750).service("pour", at(20, "19:05"), 2, 51, 750, 600);
    week.count(11, CLOSED, [{ lot: 1, after: 4 }, { lot: 2, after: 5 }, { lot: 2, bottle: 51, after: 600 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", expected: 4500, counted: 4350, variance: -150 });
  });

  it("does not call a delivery that nobody counted a shortage", async () => {
    const week = restockable();
    week.lot(2, WINE, at(20, "18:00"), 6);
    week.count(11, CLOSED, [{ lot: 1, after: 10 }]);
    const view = await read(week);
    expect(rowFor(view, WINE)).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/delivery.*not fully counted at closing/i) });
  });

  it("does not call a delivery counted in only one of its two places a shortage", async () => {
    const week = restockable();
    week.lot(2, WINE, at(20, "18:00"), 6);
    week.move(at(20, "18:30"), 2, 61, CELLAR, BAR).move(at(20, "18:31"), 2, 62, CELLAR, BAR);
    week.count(11, CLOSED, [{ lot: 1, after: 10 }, { lot: 2, place: BAR, after: 2 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/not fully counted/i) });
  });

  it("refuses a new lot that has no receiving record instead of showing a surplus", async () => {
    const week = restockable();
    week.lot(2, WINE, at(20, "18:00"), 6, { recorded: false });
    week.count(11, CLOSED, [{ lot: 1, after: 10 }, { lot: 2, after: 6 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/receiving record/i) });
  });

  it("refuses an older lot that only the closing count covered", async () => {
    const week = restockable();
    week.lot(2, WINE, at(2, "10:00"), 6);
    week.count(11, CLOSED, [{ lot: 1, after: 10 }, { lot: 2, after: 6 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/opening count did not cover/i) });
  });

  it("leaves out a lot received after the closing cutoff, to the microsecond", async () => {
    const week = restockable();
    week.lot(2, WINE, "2026-12-20T23:30:00.000001Z", 6);
    week.count(11, CLOSED, [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", expected: 7500, variance: 0, unexplained: 0 });
  });

  it("needs no count for a delivery that was reversed before closing", async () => {
    const week = restockable();
    week.reverse(week.lot(2, WINE, at(20, "18:00"), 6), at(20, "19:00"));
    week.count(11, CLOSED, [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", expected: 7500, variance: 0 });
  });

  it("does not open a wine at zero when a delivery it held then was reversed later", async () => {
    const week = venueWeek();
    week.lot(1, 301, at(1, "10:00"), 4);
    const uncounted = week.lot(2, WINE, at(19, "10:00"), 12);
    week.count(10, OPENED, [{ lot: 1, after: 4 }]);
    week.reverse(uncounted, at(20, "18:00"));
    week.lot(3, WINE, at(20, "18:00"), 6);
    week.count(11, CLOSED, [{ lot: 1, after: 4 }, { lot: 3, after: 6 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({
      status: "unavailable", variance: null, message: expect.stringMatching(/opening count is missing/i), window: { openingBasis: "none" },
    });
  });

  it("follows a correction: the old delivery reversed and a new one received at the same moment", async () => {
    const week = venueWeek();
    const wrong = week.lot(1, WINE, at(19, "10:00"), 12);
    week.count(10, OPENED, [{ lot: 1, after: 12 }]);
    week.reverse(wrong, at(20, "18:00"));
    week.lot(2, WINE, at(20, "18:00"), 6);
    week.count(11, CLOSED, [{ lot: 2, after: 6 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", openingMl: 9000, expected: 4500, counted: 4500, variance: 0 });
  });
});

describe("variance after a move", () => {
  it("counts a moved bottle once and expects no change in stock", async () => {
    const week = restockable();
    week.move(at(20, "18:00"), 1, 61, CELLAR, BAR);
    week.count(11, CLOSED, [{ lot: 1, after: 9 }, { lot: 1, place: BAR, after: 1 }]);
    const view = await read(week);
    expect(view.status).toBe("available");
    expect(rowFor(view, WINE)).toMatchObject({ openingMl: 7500, expected: 7500, counted: 7500, variance: 0, effectsCount: 0 });
  });

  it("follows a lot moved whole, so its old place need not be counted", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 2);
    week.count(10, OPENED, [{ lot: 1, after: 2 }]);
    week.move(at(20, "18:00"), 1, 61, CELLAR, BAR).move(at(20, "18:01"), 1, 62, CELLAR, BAR);
    week.count(11, CLOSED, [{ lot: 1, place: BAR, after: 2 }]);
    const view = await read(week);
    expect(rowFor(view, WINE)).toMatchObject({ status: "available", expected: 1500, counted: 1500, variance: 0, window: { openingAt: OPENED } });
  });

  it("refuses when the place a bottle moved to was not counted", async () => {
    const week = restockable();
    week.move(at(20, "18:00"), 1, 61, CELLAR, BAR);
    week.count(11, CLOSED, [{ lot: 1, after: 9 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/not in the closing count/i) });
  });

  it("refuses when the new place already held bottles nobody counted at opening", async () => {
    const week = restockable();
    week.move(at(20, "18:00"), 1, 61, CELLAR, BAR);
    week.count(11, CLOSED, [{ lot: 1, after: 9 }, { lot: 1, place: BAR, before: 4, after: 4 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/opening count did not cover/i) });
  });

  it("refuses when an opened bottle was not counted at closing", async () => {
    const week = restockable();
    week.service("open", at(20, "19:00"), 1, 51, 750, 750).service("pour", at(20, "19:05"), 1, 51, 750, 500);
    week.count(11, CLOSED, [{ lot: 1, after: 9 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", message: expect.stringMatching(/not in the closing count/i) });
  });
});

describe("a delivery recorded after several counts of its wine", () => {
  const nights = { first: { openingAt: at(17, "23:00"), cutoff: at(18, "23:00") }, second: { openingAt: at(18, "23:00"), cutoff: at(19, "23:00") } };
  /** Five, six, then seven bottles, and only one delivered, after all three counts. */
  const growing = () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.count(10, at(17, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(18, "23:00"), [{ lot: 1, before: 5, after: 6 }])
      .count(12, at(19, "23:00"), [{ lot: 1, before: 6, after: 7 }]);
    week.lot(2, WINE, at(20, "10:00"), 1);
    return week;
  };

  it("explains only the last count before it", async () => {
    expect(rowFor(await read(growing(), nights.first), WINE)).toMatchObject({ variance: 750, unexplained: 750 });
    expect(rowFor(await read(growing(), nights.second), WINE)).toMatchObject({ variance: 750, unexplained: 0 });
  });

  it("explains nothing when a later count was not read and may have covered the wine", async () => {
    expect(rowFor(await read(growing(), { closingSessionId: id(11) }), WINE)).toMatchObject({ variance: 750, unexplained: 750 });
  });

  it("still explains the count of its own wine when only other wines were counted since", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 5);
    week.lot(3, 400, at(1, "10:00"), 2);
    week.count(10, at(17, "23:00"), [{ lot: 1, after: 5 }]).count(11, at(18, "23:00"), [{ lot: 1, before: 5, after: 6 }])
      .count(12, at(19, "23:00"), [{ lot: 3, after: 2 }]);
    week.lot(2, WINE, at(20, "10:00"), 1);
    expect(rowFor(await read(week), WINE)).toMatchObject({ variance: 750, unexplained: 0 });
  });
});

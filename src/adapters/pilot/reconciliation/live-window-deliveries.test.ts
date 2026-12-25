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

describe("variance after a counted delivery is corrected", () => {
  /** 6 delivered and `counted` found at opening. At 18:00 the delivery is replaced by one of `right`, which takes over the count. */
  function corrected(counted: number, right: number) {
    const week = venueWeek(), wrong = week.lot(1, WINE, at(19, "10:00"), 6);
    week.count(10, OPENED, [{ lot: 1, before: 6, after: counted }]);
    week.restate(at(20, "17:59"), 1, counted, 6).reverse(wrong, at(20, "18:00"));
    week.lot(2, WINE, at(20, "18:00"), right);
    return week.restate(at(20, "18:01"), 2, right, counted);
  }

  it("refuses rather than show the corrected number as missing bottles", async () => {
    for (const [counted, right] of [[6, 8], [4, 6], [4, 8]]) {
      const week = corrected(counted, right).count(11, CLOSED, [{ lot: 2, after: counted }]);
      expect(rowFor(await read(week), WINE), `${counted} of ${right}`).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/corrected after it had been counted/i) });
    }
  });

  it("refuses after a delivery counted short was taken back, or replaced by another wine", async () => {
    for (const replacement of [null, 301]) {
      const week = venueWeek(), wrong = week.lot(1, WINE, at(19, "10:00"), 6);
      week.lot(3, WINE, at(18, "10:00"), 2);
      week.count(10, OPENED, [{ lot: 1, before: 6, after: 4 }, { lot: 3, after: 2 }]);
      week.restate(at(20, "17:59"), 1, 4, 6).reverse(wrong, at(20, "18:00"));
      if (replacement) week.lot(2, replacement, at(20, "18:00"), 5);
      week.count(11, CLOSED, [{ lot: 3, after: 2 }]);
      expect(rowFor(await read(week), WINE), String(replacement)).toMatchObject({ status: "unavailable", variance: null, message: expect.stringMatching(/corrected after it had been counted/i) });
    }
  });

  it("sees what two counts of another place left out of a delivery corrected later", async () => {
    const week = venueWeek(), wrong = week.lot(1, WINE, at(1, "10:00"), 6);
    week.move(at(2, "10:00"), 1, 61, CELLAR, BAR).count(9, at(3, "10:00"), [{ lot: 1, before: 5, after: 8 }]);
    week.count(10, OPENED, [{ lot: 1, place: BAR, after: 1 }]).count(11, CLOSED, [{ lot: 1, place: BAR, after: 1 }]);
    week.move(at(21, "09:00"), 1, 61, BAR, CELLAR).restate(at(21, "09:59"), 1, 9, 6).reverse(wrong, at(21, "10:00"));
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "unavailable", variance: null });
  });

  it("does not miss bottles of a delivery counted down to nothing and taken back later", async () => {
    const week = venueWeek(), wrong = week.lot(1, WINE, at(1, "10:00"), 6);
    week.lot(3, WINE, at(1, "10:00"), 2);
    week.count(9, at(18, "10:00"), [{ lot: 1, before: 6, after: 0 }, { lot: 3, after: 2 }]);
    week.count(10, OPENED, [{ lot: 3, after: 2 }]).count(11, CLOSED, [{ lot: 3, after: 2 }]);
    week.restate(at(21, "09:59"), 1, 0, 6).reverse(wrong, at(21, "10:00"));
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", variance: 0 });
  });

  it("knows where a delivery taken back later had stood, whatever was counted elsewhere", async () => {
    const both = (week: ReturnType<typeof venueWeek>) => week.count(10, OPENED, [{ lot: 1, place: BAR, after: 0 }, { lot: 3, place: BAR, after: 2 }])
      .count(11, CLOSED, [{ lot: 1, place: BAR, after: 0 }, { lot: 3, place: BAR, after: 2 }]);
    const start = () => {
      const week = venueWeek(), wrong = week.lot(1, WINE, at(1, "10:00"), 1);
      week.lot(3, WINE, at(1, "10:00"), 2);
      for (const bottle of [71, 72]) week.move(at(2, "10:00"), 3, bottle, CELLAR, BAR);
      // Lot 1 has stood at the bar too: only then can it be counted there.
      week.move(at(2, "11:00"), 1, 61, CELLAR, BAR).move(at(2, "12:00"), 1, 61, BAR, CELLAR);
      return { week, wrong };
    };
    // Counted in full at the bar after closing, moved back and taken back: the bar is not its home.
    const counted = start();
    both(counted.week).move(at(21, "08:00"), 1, 61, CELLAR, BAR).count(12, at(21, "08:30"), [{ lot: 1, place: BAR, after: 1 }])
      .move(at(21, "09:00"), 1, 61, BAR, CELLAR).reverse(counted.wrong, at(21, "10:00"));
    // Set aside and taken back, then counted at nothing.
    const zero = start();
    both(zero.week).count(13, at(21, "09:00"), [{ lot: 1, after: 1 }]).restate(at(21, "09:59"), 1, 1, 1).reverse(zero.wrong, at(21, "10:00")).count(12, at(21, "11:00"), [{ lot: 1, after: 0 }]);
    // Never counted at home and taken back without a set-aside.
    const never = start();
    both(never.week).reverse(never.wrong, at(21, "10:00"));
    // Split over two places, only the bar counted, moved back and taken back.
    const split = { week: venueWeek() }, halves = split.week.lot(1, WINE, at(1, "10:00"), 2);
    split.week.move(at(2, "10:00"), 1, 61, CELLAR, BAR).count(10, OPENED, [{ lot: 1, place: BAR, after: 1 }]).count(11, CLOSED, [{ lot: 1, place: BAR, after: 1 }])
      .move(at(21, "09:00"), 1, 61, BAR, CELLAR).reverse(halves, at(21, "10:00"));
    for (const [name, { week }] of Object.entries({ counted, zero, never, split })) {
      expect(rowFor(await read(week, { closingSessionId: id(11) }), WINE), name).toMatchObject({ status: "unavailable", variance: null });
    }
  });

  it("still compares when a delivery taken back later was counted where it stood", async () => {
    const week = venueWeek(), wrong = week.lot(1, WINE, at(1, "10:00"), 1);
    week.move(at(2, "10:00"), 1, 61, CELLAR, BAR).count(10, OPENED, [{ lot: 1, place: BAR, after: 1 }]).count(11, CLOSED, [{ lot: 1, place: BAR, after: 1 }]);
    week.move(at(21, "09:00"), 1, 61, BAR, CELLAR).reverse(wrong, at(21, "10:00"));
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", variance: 0 });
  });

  it("still compares when the count changed nothing", async () => {
    const week = corrected(6, 6).count(11, CLOSED, [{ lot: 2, after: 5, before: 6 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", expected: 4500, counted: 3750, variance: -750 });
  });

  it("compares again from the next count on", async () => {
    const week = corrected(4, 8).count(11, CLOSED, [{ lot: 2, after: 4 }]).count(12, at(21, "23:30"), [{ lot: 2, before: 4, after: 3 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", expected: 3000, counted: 2250, variance: -750 });
  });

  it("keeps an earlier comparison as it was when the correction comes after it", async () => {
    const week = venueWeek(), wrong = week.lot(1, WINE, at(1, "10:00"), 6);
    week.count(10, OPENED, [{ lot: 1, before: 6, after: 4 }]).count(11, CLOSED, [{ lot: 1, after: 4 }]);
    week.restate(at(21, "09:59"), 1, 4, 6).reverse(wrong, at(21, "10:00"));
    week.lot(2, WINE, at(21, "10:00"), 8);
    week.restate(at(21, "10:01"), 2, 8, 4);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", expected: 3000, counted: 3000, variance: 0 });
  });

  it("does not ask for a count of a replacement that took one over, and does for any other", async () => {
    for (const carried of [true, false]) {
      const week = venueWeek(), wrong = week.lot(1, WINE, at(1, "10:00"), 6);
      week.lot(3, 301, at(1, "10:00"), 2);
      week.count(10, OPENED, [{ lot: 1, after: 6 }, { lot: 3, after: 2 }]).count(11, CLOSED, [{ lot: 1, after: 6 }]);
      week.reverse(wrong, at(21, "10:00")).lot(2, WINE, at(21, "10:00"), 8);
      if (carried) week.restate(at(21, "10:01"), 2, 8, 6);
      week.count(12, at(21, "23:30"), [{ lot: 3, after: 2 }]);
      const row = rowFor(await read(week), WINE);
      expect(row).toMatchObject({ status: "available", variance: 0 });
      if (carried) expect(row).not.toHaveProperty("note"); else expect(row?.note).toMatch(/not been counted yet/i);
    }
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

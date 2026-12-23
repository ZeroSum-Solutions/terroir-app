import { describe, expect, it } from "vitest";

import { readLiveReconciliationWindow, type LiveReconciliationParams } from "./index";
import { id, SCOPE, stubDb } from "./live-window.fixtures.test-helper";
import { at, BAR, CELLAR, rowFor, venueWeek } from "./live-window.scenario.test-helper";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");
const WINE = 300;
const OTHER = 301;
const OPENED = at(20, "16:00");
const CLOSED = at(20, "23:30");
type Week = ReturnType<typeof venueWeek>;
const read = (week: Week, params: LiveReconciliationParams = {}) =>
  readLiveReconciliationWindow(stubDb(week.tables()).client, SCOPE, params, NOW);
const refusedFor = (message: RegExp) => ({ status: "unavailable", variance: null, expected: null, message: expect.stringMatching(message) });
const NOT_AT_OPENING = /opening count did not cover/i;

describe("a delivery the opening count missed and that was then taken back", () => {
  const withMissedLot = () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 10);
    return { week, missed: week.lot(2, WINE, at(2, "10:00"), 6) };
  };

  it("is refused, not shown as a surplus, when it was replaced by a corrected one", async () => {
    const { week, missed } = withMissedLot();
    week.count(10, OPENED, [{ lot: 1, after: 10 }]).reverse(missed, at(20, "18:00"));
    week.lot(3, WINE, at(20, "18:00"), 4);
    week.count(11, CLOSED, [{ lot: 1, after: 10 }, { lot: 3, after: 4 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(refusedFor(NOT_AT_OPENING));
  });

  it("is refused when it was only reversed", async () => {
    const { week, missed } = withMissedLot();
    week.count(10, OPENED, [{ lot: 1, after: 10 }]).reverse(missed, at(20, "18:00")).count(11, CLOSED, [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(refusedFor(NOT_AT_OPENING));
  });

  it("is refused when the opening count covered only one of its places", async () => {
    const { week, missed } = withMissedLot();
    week.count(10, OPENED, [{ lot: 1, after: 10 }, { lot: 2, after: 4 }]).reverse(missed, at(20, "18:00")).count(11, CLOSED, [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(refusedFor(NOT_AT_OPENING));
  });

  it("reconciles when the opening count covered all of it, in both places", async () => {
    const { week, missed } = withMissedLot();
    week.count(10, OPENED, [{ lot: 1, after: 10 }, { lot: 2, after: 4 }, { lot: 2, place: BAR, after: 2 }]);
    week.reverse(missed, at(20, "18:00")).count(11, CLOSED, [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", expected: 7500, counted: 7500, variance: 0 });
  });

  it.each([
    ["is refused when the opening count found fewer bottles than were taken back", 6, 4, refusedFor(NOT_AT_OPENING)],
    ["reconciles when the opening count corrected the records up to the full delivery", 4, 6, { status: "available", variance: 0 }],
  ])("%s", async (_name, before, after, expected) => {
    const { week, missed } = withMissedLot();
    week.count(10, OPENED, [{ lot: 1, after: 10 }, { lot: 2, before, after }]).reverse(missed, at(20, "18:00")).count(11, CLOSED, [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(expected);
  });

  it("is refused when its receiving record is unclear, so the calculation cannot subtract it", async () => {
    const { week, missed } = withMissedLot();
    const tables = week.count(10, OPENED, [{ lot: 1, after: 10 }, { lot: 2, after: 6 }])
      .reverse(missed, at(20, "18:00")).count(11, CLOSED, [{ lot: 1, after: 10 }]).tables();
    // A second line on the same receipt: one movement no longer states this lot's quantity.
    const lots = tables.stock_lots.data as { package_id: string; id: string; disposition: { line: Record<string, unknown> } }[];
    const second = structuredClone(lots[1]);
    second.id = id(9);
    second.disposition.line.id = id(8);
    (second.disposition as Record<string, unknown>).receipt_line_id = id(8);
    lots.push(second);
    const view = await readLiveReconciliationWindow(stubDb(tables).client, SCOPE, {}, NOW);
    expect(rowFor(view, WINE)).toMatchObject(refusedFor(/taken back.*receiving record/i));
  });
});

it("reconciles a delivery that was moved, moved back and then reversed before closing", async () => {
  const week = venueWeek();
  week.lot(1, WINE, at(1, "10:00"), 10);
  week.count(10, OPENED, [{ lot: 1, after: 10 }]);
  const mistaken = week.lot(2, WINE, at(20, "17:00"), 6);
  week.move(at(20, "17:10"), 2, 61, CELLAR, BAR).move(at(20, "17:20"), 2, 61, BAR, CELLAR).reverse(mistaken, at(20, "18:00"));
  week.count(11, CLOSED, [{ lot: 1, after: 10 }]);
  expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", expected: 7500, variance: 0 });
});

describe("stock that changed between two parts of tonight's count", () => {
  const lastNight = (sealed: number) => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 12);
    return week.count(10, at(19, "23:00"), [{ lot: 1, after: sealed }]);
  };
  const SPLIT = /more than one part.*changed between/i;

  it("does not compare part 1 with part 2 when the bottles were moved between them", async () => {
    const week = lastNight(5).count(11, at(20, "23:00"), [{ lot: 1, before: 5, after: 2 }]);
    week.move(at(20, "23:10"), 1, 61, CELLAR, BAR).move(at(20, "23:11"), 1, 62, CELLAR, BAR);
    week.count(12, at(20, "23:30"), [{ lot: 1, place: BAR, after: 2 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(refusedFor(SPLIT));
  });

  it("does not compare them when the last bottle was opened and poured between them", async () => {
    const week = lastNight(5).count(11, at(20, "23:00"), [{ lot: 1, before: 5, after: 1 }]);
    week.service("open", at(20, "23:10"), 1, 51, 750, 750).service("pour", at(20, "23:11"), 1, 51, 750, 600).sale(at(20, "23:12"), WINE, 150);
    week.count(12, at(20, "23:30"), [{ lot: 1, bottle: 51, after: 600 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(refusedFor(SPLIT));
  });

  // The records look the same as a split count, so the safe answer is the same.
  it("also refuses two counts within six hours when the last bottle was opened between them", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 1);
    week.count(10, at(20, "18:00"), [{ lot: 1, after: 1 }]);
    week.service("open", at(20, "19:00"), 1, 51, 750, 750).service("pour", at(20, "19:01"), 1, 51, 750, 600);
    week.count(11, at(20, "23:00"), [{ lot: 1, bottle: 51, after: 600 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(refusedFor(SPLIT));
  });

  it("also refuses two counts within six hours when the whole lot moved between them", async () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 1);
    week.count(10, at(20, "18:00"), [{ lot: 1, after: 1 }]).move(at(20, "19:00"), 1, 61, CELLAR, BAR);
    week.count(11, at(20, "23:00"), [{ lot: 1, place: BAR, after: 1 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(refusedFor(SPLIT));
  });
});

describe("an open bottle the opening count missed", () => {
  const missedOpen = () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 12);
    return week.count(10, OPENED, [{ lot: 1, after: 9 }]);
  };

  it("is refused after a delivery when it was poured and sold", async () => {
    const week = missedOpen();
    week.lot(2, WINE, at(20, "18:00"), 6);
    week.service("pour", at(20, "19:00"), 1, 51, 150, 0).service("close", at(20, "19:01"), 1, 51, 0, 0).sale(at(20, "19:02"), WINE, 150);
    week.count(11, CLOSED, [{ lot: 1, after: 9 }, { lot: 2, after: 6 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(refusedFor(NOT_AT_OPENING));
  });

  it.each(["pour", "waste", "close"] as const)("is refused without a delivery when the records show a %s from it", async (kind) => {
    const week = missedOpen().service(kind, at(20, "19:00"), 1, 51, kind === "close" ? 0 : 450, 0);
    if (kind !== "close") week.service("close", at(20, "19:05"), 1, 51, 0, 0);
    week.count(11, CLOSED, [{ lot: 1, after: 9 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject(refusedFor(NOT_AT_OPENING));
  });
});

describe("a bottle recorded as empty", () => {
  const poured = () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 12);
    week.count(10, OPENED, [{ lot: 1, after: 10 }, { lot: 1, bottle: 51, after: 500 }]);
    return week.service("pour", at(20, "19:00"), 1, 51, 500, 0).sale(at(20, "19:01"), WINE, 500);
  };

  it("must still be counted while it is open", async () => {
    expect(rowFor(await read(poured().count(11, CLOSED, [{ lot: 1, after: 10 }])), WINE))
      .toMatchObject(refusedFor(/recorded as empty but was neither closed nor/i));
  });

  it("may be left out once it was closed", async () => {
    const week = poured().service("close", at(20, "19:05"), 1, 51, 0, 0).count(11, CLOSED, [{ lot: 1, after: 10 }]);
    expect(rowFor(await read(week), WINE)).toMatchObject({ status: "available", variance: 0 });
  });
});

describe("a wine delivered and never counted", () => {
  const NEVER = /delivery.*no count has covered/i;
  /** Another wine is counted twice; WINE only ever arrives. */
  const counted = (setup: (week: Week) => void) => {
    const week = venueWeek();
    week.lot(1, OTHER, at(1, "10:00"), 4);
    setup(week);
    return week.count(10, OPENED, [{ lot: 1, after: 4 }]).count(11, CLOSED, [{ lot: 1, after: 4 }]);
  };

  it("gets its own unavailable row without an invented count of zero", async () => {
    const week = counted((w) => w.lot(2, WINE, at(20, "18:00"), 6));
    const view = await read(week);
    expect(view.status).toBe("partial");
    expect(rowFor(view, OTHER)).toMatchObject({ status: "available", variance: 0 });
    expect(rowFor(view, WINE)).toMatchObject({ ...refusedFor(NEVER), counted: null, count: null, label: expect.stringContaining("Cuvee 300") });
    const filtered = await read(week, { packageId: id(WINE) });
    expect(filtered).toMatchObject({ status: "unavailable", cutoff: CLOSED, inputSha256: null, unavailableReason: expect.stringMatching(NEVER) });
    expect(filtered.packages).toEqual([rowFor(view, WINE)]);
  });

  it.each<[string, (week: Week) => void]>([
    ["arrived at or before the opening count", (w) => w.lot(2, WINE, OPENED, 6)],
    ["arrived after the closing cutoff", (w) => w.lot(2, WINE, "2026-12-20T23:30:00.000001Z", 6)],
    ["was taken back before closing", (w) => w.reverse(w.lot(2, WINE, at(20, "18:00"), 6), at(20, "19:00"))],
    ["was opened, emptied and closed before closing", (w) => {
      w.lot(2, WINE, at(20, "18:00"), 1);
      w.service("open", at(20, "19:00"), 2, 51, 750, 750).service("pour", at(20, "19:01"), 2, 51, 750, 0).service("close", at(20, "19:02"), 2, 51, 0, 0);
    }],
  ])("is not listed when the delivery %s", async (_name, setup) => {
    const view = await read(counted(setup));
    expect(view.status).toBe("available");
    expect(rowFor(view, WINE)).toBeUndefined();
  });

  it("stays listed on later nights of the same week, then drops out with the week", async () => {
    const nightly = (delivered: number) => {
      const week = venueWeek();
      week.lot(1, OTHER, at(1, "10:00"), 4);
      week.lot(2, WINE, at(delivered, "18:00"), 6);
      for (let day = 10; day <= 20; day++) week.count(day, at(day, "23:00"), [{ lot: 1, after: 4 }]);
      return week;
    };
    expect(rowFor(await read(nightly(17)), WINE)).toMatchObject(refusedFor(NEVER));
    expect(rowFor(await read(nightly(12)), WINE)).toBeUndefined();
    // A caller who names both counts gets only what arrived between them.
    const pinned = { openingAt: at(19, "23:00"), cutoff: at(20, "23:00") };
    expect(rowFor(await read(nightly(17), pinned), WINE)).toBeUndefined();
    expect(rowFor(await read(nightly(20), pinned), WINE)).toMatchObject(refusedFor(NEVER));
  });

  it("is not listed when it was counted after it arrived, however long ago", async () => {
    const week = venueWeek();
    week.lot(1, OTHER, at(1, "10:00"), 4);
    week.lot(2, WINE, at(5, "10:00"), 6);
    week.count(8, at(4, "23:00"), [{ lot: 1, after: 4 }]).count(9, at(6, "23:00"), [{ lot: 2, after: 6 }]);
    const view = await read(week.count(11, CLOSED, [{ lot: 1, after: 4 }]));
    expect(view).toMatchObject({ status: "available", openingAt: at(4, "23:00") });
    expect(rowFor(view, WINE)).toBeUndefined();
  });
});

describe("a report that cannot read all of its period", () => {
  const busyWeek = () => {
    const week = venueWeek();
    week.lot(1, WINE, at(1, "10:00"), 20);
    week.lot(2, OTHER, at(1, "10:00"), 20);
    week.count(10, at(17, "12:00"), [{ lot: 1, after: 10 }]).count(11, at(18, "12:00"), [{ lot: 1, after: 10 }]);
    for (let i = 0; i < 202; i++) {
      week.count(100 + i, at(19, `${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`), [{ lot: 2, after: 8 }]);
    }
    return week;
  };
  const MAY_BE_MISSING = /may be missing/i;

  it("says so even when a wine it did read cannot be compared", async () => {
    const some = busyWeek();
    some.lot(3, 302, at(19, "10:30"), 6);
    const partial = await read(some);
    expect(rowFor(partial, 302)).toMatchObject({ status: "unavailable" });
    expect(partial).toMatchObject({ status: "partial", unavailableReason: expect.stringMatching(MAY_BE_MISSING) });
    // Tonight's last pour is from a bottle nobody opened, so the only wine read is refused too.
    const none = busyWeek().service("pour", "2026-12-19T13:20:30.000000Z", 2, 51, 150, 0);
    expect(await read(none)).toMatchObject({ status: "unavailable", unavailableReason: expect.stringMatching(/opening count.*may be missing/i) });
  });

  it("says wines may be missing instead of reading as complete", async () => {
    const week = busyWeek();
    const view = await read(week);
    expect(view).toMatchObject({ status: "partial", unavailableReason: expect.stringMatching(MAY_BE_MISSING) });
    expect(rowFor(view, OTHER)).toMatchObject({ status: "available", variance: 0 });
    expect(await read(week, { packageId: id(WINE) })).toMatchObject({ status: "unavailable", unavailableReason: expect.stringMatching(/too far back/i) });
    expect((await read(week, { packageId: id(OTHER) })).status).toBe("available");
  });
});

it("never returns an opening later than the cutoff for a wine counted only once", async () => {
  const week = venueWeek();
  week.lot(1, WINE, at(1, "10:00"), 6);
  week.lot(2, OTHER, at(1, "10:00"), 6);
  week.count(10, at(19, "16:00"), [{ lot: 1, after: 6 }]).count(11, at(20, "12:00"), [{ lot: 2, after: 6 }]).count(12, at(20, "23:00"), [{ lot: 2, after: 6 }]);
  expect(await read(week, { packageId: id(WINE) })).toMatchObject({ status: "unavailable", openingAt: at(19, "16:00"), cutoff: at(19, "16:00") });
});

it("refuses only the wine whose joined parts hold more count lines than one calculation can take", async () => {
  const week = venueWeek();
  week.lot(1, OTHER, at(1, "10:00"), 6);
  week.lot(2, WINE, at(1, "10:00"), 1001);
  const lines = Array.from({ length: 1001 }, (_, i) => ({ lot: 2, place: 5000 + i, after: 1 }));
  // Eleven parts of up to 100 lines on each night, a minute apart.
  for (const [session, day] of [[100, 19], [200, 20]] as const) {
    for (let part = 0; part < 11; part++) {
      const first = part === 0 ? [{ lot: 1, after: 6 }] : [];
      week.count(session + part, at(day, `23:${String(part).padStart(2, "0")}`), [...first, ...lines.slice(part * 100, part * 100 + 100)]);
    }
  }
  const view = await read(week);
  expect(view.status).toBe("partial");
  expect(rowFor(view, WINE)).toMatchObject(refusedFor(/more than 1,000 count lines/i));
  expect(await read(week, { packageId: id(OTHER) })).toMatchObject({ status: "available", packages: [{ variance: 0 }] });
});

import { describe, expect, it } from "vitest";
import { allocateSealedCount, groupSealedLots, LOT_COUNT_LIMIT } from "./count-lot-groups";
import { id } from "./fixtures.test-helper";

const total = (counts: number[]) => counts.reduce((sum, count) => sum + count, 0);

describe("allocateSealedCount", () => {
  it.each([
    ["equal", [2, 6, 3], 11, [2, 6, 3]],
    ["short: the oldest lot gives first", [2, 6, 3], 10, [1, 6, 3]],
    ["short past the oldest lot", [2, 6, 3], 7, [0, 4, 3]],
    ["over: the newest lot takes it", [2, 6, 3], 15, [2, 6, 7]],
    ["zero", [2, 6, 3], 0, [0, 0, 0]],
    ["found where none was expected", [0, 0], 1, [0, 1]],
    ["over, past the newest lot's limit", [2, 6, 990], 1010, [2, 8, 1000]],
    ["the limit of every lot", [2, 6], 2000, [1000, 1000]],
    ["one lot", [6], 4, [4]],
  ])("%s", (_name, expected, counted, targets) => expect(allocateSealedCount(expected, counted)).toEqual(targets));

  it.each([
    ["extra ones skip a newer reversed delivery", [6, 0], 8, [false, true], [8, 0]],
    ["and go on to the next newest that stands", [6, 995, 2], 1010, [false, false, true], [8, 1000, 2]],
    ["missing ones still come off the oldest, reversed or not", [2, 6], 5, [true, false], [0, 5]],
    ["a reversed delivery alone can keep its number", [3], 3, [true], [3]],
  ])("%s", (_name, expected, counted, reversed, targets) => expect(allocateSealedCount(expected, counted, reversed)).toEqual(targets));

  it("refuses more than the deliveries that stand can take", () => {
    expect(() => allocateSealedCount([3], 4, [true])).toThrow(RangeError);
    expect(() => allocateSealedCount([6, 2], 1003, [false, true])).toThrow(RangeError);
  });
  it("always adds up to the typed number, keeps every lot in range and leaves its input alone", () => {
    for (const expected of [[0], [0, 0, 0], [1, 1000], [1000, 0, 7], [3, 999, 12, 0, 5]]) {
      const before = [...expected], max = expected.length * LOT_COUNT_LIMIT;
      for (let counted = 0; counted <= max; counted += counted < 40 || counted > max - 40 ? 1 : 37) {
        const targets = allocateSealedCount(expected, counted);
        expect(total(targets)).toBe(counted);
        expect(targets.every(target => Number.isInteger(target) && target >= 0 && target <= LOT_COUNT_LIMIT)).toBe(true);
        expect(allocateSealedCount(expected, counted)).toEqual(targets);
      }
      expect(expected).toEqual(before);
    }
  });
  it("refuses a total or an expected count it can't place", () => {
    for (const counted of [-1, 1.5, 2001, Number.NaN]) expect(() => allocateSealedCount([1, 1], counted)).toThrow(RangeError);
    for (const expected of [[], [1001], [-1], [0.5]]) expect(() => allocateSealedCount(expected, 0)).toThrow(RangeError);
  });
});

describe("groupSealedLots", () => {
  const lot = (n: number, place = 15) => ({ lotId: id(n), custodyLocationId: id(place) });
  const ids = (lots: { lotId: string }[]) => lots.map(item => item.lotId);
  it("joins one package at one place, and keeps another place, another package and a lot stock no longer has apart", () => {
    const facts = new Map([[id(1), { packageId: id(50) }], [id(2), { packageId: id(50) }], [id(3), { packageId: id(51) }]]);
    const groups = groupSealedLots([lot(2), lot(4), lot(1), lot(3), lot(1, 16), lot(5)], facts);
    expect(groups.map(group => ids(group.lots))).toEqual([[id(1), id(2)], [id(4)], [id(3)], [id(1)], [id(5)]]);
    expect(groups.map(group => group.packageId)).toEqual([id(50), null, id(51), id(50), null]);
  });
  it("puts the oldest delivery first by arrival time, whatever the ids or time zone", () => {
    const facts = new Map([[id(1), { packageId: id(50), receivedAt: "2026-12-02T08:00:00+00:00" }],
      [id(2), { packageId: id(50), receivedAt: "2026-12-02T08:30:00+02:00" }], [id(3), { packageId: id(50), receivedAt: "2026-11-01T00:00:00Z" }]]);
    expect(groupSealedLots([lot(1), lot(2), lot(3)], facts)[0]).toMatchObject({ deliveryOrderKnown: true, lots: [lot(3), lot(2), lot(1)] });
  });
  it("orders two deliveries in the same millisecond by the digits the database keeps", () => {
    const facts = new Map([[id(1), { packageId: id(50), receivedAt: "2026-12-02T08:00:00.123999Z" }], [id(2), { packageId: id(50), receivedAt: "2026-12-02T08:00:00.123001Z" }]]);
    expect(groupSealedLots([lot(1), lot(2)], facts)[0].lots).toEqual([lot(2), lot(1)]);
  });
  it("falls back to lot id order, and says so, when any delivery has no date", () => {
    const facts = new Map([[id(1), { packageId: id(50), receivedAt: "2026-12-02T08:00:00Z" }], [id(2), { packageId: id(50) }]]);
    expect(groupSealedLots([lot(2), lot(1)], facts)[0]).toMatchObject({ deliveryOrderKnown: false, lots: [lot(1), lot(2)] });
  });
});

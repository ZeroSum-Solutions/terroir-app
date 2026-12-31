import { describe, expect, it } from "vitest";

import { averageOf, countsInRating, rangesOf } from "./rules";

const by = (...stars: number[]) => stars.map((halfStars, index) => ({ memberId: `member ${index}`, halfStars }));

describe("the rating", () => {
  const counts = { audience: "everyone", current: true, hidden: false, writerStands: true, byProducer: false } as const;
  it("counts what everyone or every member may read, and nothing else", () => {
    expect(countsInRating(counts)).toBe(true);
    expect(countsInRating({ ...counts, audience: "members" })).toBe(true);
    for (const change of [{ audience: "followers" }, { audience: "only_me" }, { current: false }, { hidden: true }, { writerStands: false }, { byProducer: true }] as const) expect(countsInRating({ ...counts, ...change })).toBe(false);
  });

  it("shows an average from five people, and one person with five vintages is one", () => {
    expect(averageOf([])).toEqual({ count: 0, average: null });
    expect(averageOf(by(10, 9, 9, 8))).toEqual({ count: 4, average: null });
    expect(averageOf(Array.from({ length: 5 }, () => ({ memberId: "one", halfStars: 10 })))).toEqual({ count: 5, average: null });
    expect(averageOf(by(10, 9, 9, 8, 7))).toEqual({ count: 5, average: 4.3 });
    // 4.45 goes up, as the database rounds it.
    expect(averageOf(by(9, 9, 9, 9, 9, 9, 9, 9, 9, 8))).toEqual({ count: 10, average: 4.5 });
  });
});

it("finds the lowest and the highest by group and currency, without rounding", () => {
  const price = (amountMinor: string, currency: string, group = "a") => ({ price: { amountMinor, currency }, group });
  const ranges = rangesOf([price("900", "EUR"), price("100000000000", "EUR"), price("1000", "USD"), price("8", "EUR", "b"), price("9007199254740993", "EUR", "b")], ({ group }) => group);
  expect(ranges.map(({ low, high, count }) => [low, high, count])).toEqual([["900", "100000000000", 2], ["1000", "1000", 1], ["8", "9007199254740993", 2]]);
});

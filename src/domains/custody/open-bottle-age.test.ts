import { describe, expect, it } from "vitest";
import { daysOpen, openBottleAges, openBottleState } from "./open-bottle-age";

const NOW = new Date("2026-12-22T18:00:00.000Z");
const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("open bottle age", () => {
  it("asks for a check only after more than three full days", () => {
    expect(openBottleState("2026-12-19T18:00:00.000Z", NOW)).toBe("recent");
    expect(openBottleState("2026-12-19T17:59:59.999Z", NOW)).toBe("check");
    // The same instant written with an offset gives the same answer.
    expect(openBottleState("2026-12-19T13:00:00.000-05:00", NOW)).toBe("recent");
  });

  it("counts whole days and never goes below zero", () => {
    expect(daysOpen("2026-12-21T18:00:00.001Z", NOW)).toBe(0);
    expect(daysOpen("2026-12-21T18:00:00.000Z", NOW)).toBe(1);
    expect(daysOpen("2026-12-22T18:00:05.000Z", NOW)).toBe(0);
  });

  it("keeps a missing opening unknown and sorts longest open first, unknown last", () => {
    const answer = openBottleAges([
      { bottleId: id(4), openedAt: null }, { bottleId: id(3), openedAt: "2026-12-22T10:00:00Z" },
      { bottleId: id(2), openedAt: "2026-12-10T10:00:00Z" }, { bottleId: id(1), openedAt: "2026-12-10T05:00:00-05:00" },
    ], NOW);
    expect(answer.bottles).toEqual([
      { bottleId: id(1), openedAt: "2026-12-10T05:00:00-05:00", state: "check" },
      { bottleId: id(2), openedAt: "2026-12-10T10:00:00Z", state: "check" },
      { bottleId: id(3), openedAt: "2026-12-22T10:00:00Z", state: "recent" },
      { bottleId: id(4), openedAt: null, state: "unknown" },
    ]);
    expect(answer.checkAfterDays).toBe(3);
  });
});

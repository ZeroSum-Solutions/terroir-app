import { describe, expect, it } from "vitest";
import { DEMO_YEAR, uid, WINES } from "@/lens/core/fixtures";
import { initialState } from "@/lens/core/store";
import type { DemoState } from "@/lens/core/types";
import { MEALS, pickForMeal, windowStatus, windowText, type Meal } from "./pick-rule";

const bottle = (n: number) => uid(8, n);
const without = (state: DemoState, wineId: string): DemoState =>
  ({ ...state, collector: { ...state.collector, bottles: state.collector.bottles.filter((row) => row.wineId !== wineId) } });

// Worked by hand from the fixture cellar, read in 2026. The rosé's window ended in 2025.
const EXPECTED: Record<Meal, { pick: string; alternative: string | null; reason: string }> = {
  "Roast chicken": { pick: bottle(5), alternative: bottle(4), reason: "In the last year of its window and a match for roast chicken." },
  Fish: { pick: bottle(6), alternative: bottle(5), reason: "In its window and a match for fish." },
  Pasta: { pick: bottle(4), alternative: bottle(8), reason: "In its window and a match for pasta." },
  Steak: { pick: bottle(3), alternative: bottle(1), reason: "In the last year of its window and a match for steak." },
  Celebration: { pick: bottle(7), alternative: bottle(6), reason: "In its window and a match for a celebration." },
};

describe("the pick rule", () => {
  it.each(MEALS)("picks by style and window for %s", (meal) => {
    const pick = pickForMeal(initialState(), meal, DEMO_YEAR);
    expect(pick?.bottle.bottleId).toBe(EXPECTED[meal].pick);
    expect(pick?.alternative?.bottleId ?? null).toBe(EXPECTED[meal].alternative);
    expect(pick?.reason).toBe(EXPECTED[meal].reason);
    expect(pick?.alternative?.wineId).not.toBe(pick?.bottle.wineId);
  });

  it("never picks a bottle past its window", () => {
    for (const meal of MEALS) expect(pickForMeal(initialState(), meal, DEMO_YEAR)?.bottle.bottleId).not.toBe(bottle(9));
  });

  it("never picks a wine with no bottles left", () => {
    const noBrut = without(initialState(), WINES.brut.wineId);
    const celebration = pickForMeal(noBrut, "Celebration", DEMO_YEAR);
    expect(celebration?.bottle.wineId).not.toBe(WINES.brut.wineId);
    expect(celebration?.bottle.bottleId).toBe(bottle(6));
    const noSyrah = without(initialState(), WINES.syrah.wineId);
    expect(pickForMeal(noSyrah, "Steak", DEMO_YEAR)?.bottle.wineId).toBe(WINES.cabernet.wineId);
    for (const meal of MEALS) {
      for (const state of [noBrut, noSyrah]) {
        const pick = pickForMeal(state, meal, DEMO_YEAR);
        expect(state.collector.bottles).toContain(pick?.bottle);
      }
    }
  });

  it("picks nothing from a cellar that holds only bottles past their window", () => {
    const base = initialState();
    const expired = { ...base, collector: { ...base.collector, bottles: base.collector.bottles.map((row) => ({ ...row, window: { ...row.window, from: 2015, to: 2020 } })) } };
    for (const meal of [...MEALS, null]) expect(pickForMeal(expired, meal, DEMO_YEAR)).toBeNull();
  });

  it("picks nothing from an empty cellar", () => {
    const empty = { ...initialState(), collector: { ...initialState().collector, bottles: [] } };
    expect(pickForMeal(empty, "Fish", DEMO_YEAR)).toBeNull();
  });
});

describe("windows", () => {
  it("read with their source and the source year", () => {
    expect(windowText({ from: 2022, to: 2027, source: "Producer note", sourceDate: "2025-09" })).toBe("2022 to 2027 · Producer note, 2025");
  });
  it("read Window unknown when missing or broken", () => {
    expect(windowText(undefined)).toBe("Window unknown");
    expect(windowText(null)).toBe("Window unknown");
    expect(windowText({ from: 2030, to: 2020, source: "Producer note", sourceDate: "2025" })).toBe("Window unknown");
    expect(windowStatus(undefined, DEMO_YEAR)).toBe("unknown");
  });
  it("mark a closed window as past and an open one as ready", () => {
    const at = (from: number, to: number) => windowStatus({ from, to, source: "x", sourceDate: "2025" }, 2026);
    expect(at(2020, 2025)).toBe("past");
    expect(at(2022, 2026)).toBe("ready");
    expect(at(2027, 2030)).toBe("not_yet");
  });
});

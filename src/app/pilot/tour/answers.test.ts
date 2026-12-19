import { describe, expect, it } from "vitest";
import { answer, label, samples, windowText } from "./answers";
import { sampleCellar } from "./sample-cellar";
import type { TourRole } from "./types";
import { usd } from "./windows";

const YEAR = 2026;
const wines = sampleCellar(YEAR);
const byBin = (bin: string) => wines.find((w) => w.bin === bin)!;
const roles: TourRole[] = ["collector", "owner", "manager", "staff"];

describe("suggested questions", () => {
  for (const role of roles) {
    it(`answers every suggested ${role} question with wines from the sample`, () => {
      for (const query of samples(role, wines, YEAR)) {
        const result = answer(query, wines, role, YEAR);
        expect(result.wines.length, query).toBeGreaterThan(0);
        expect(result.wines.every((w) => wines.includes(w)), query).toBe(true);
      }
    });
  }
});

describe("answer", () => {
  it("never shows staff a cost or margin figure", () => {
    for (const query of ["What is the margin?", "What is the cellar worth?", "cost"]) {
      const result = answer(query, wines, "staff", YEAR);
      expect(result.wines).toHaveLength(0);
      expect(`${result.lead} ${result.detail ?? ""}`).not.toContain("$");
      expect(result.focus).toBe("value");
    }
  });

  it("works out margin and cost for owners from sealed stock", () => {
    const held = wines.filter((w) => w.bottles > 0);
    const cost = held.reduce((n, w) => n + w.bottles * w.cost, 0);
    const list = held.reduce((n, w) => n + w.bottles * w.price, 0);
    const margin = Math.round((100 * (list - cost)) / list);
    expect(answer("margin", wines, "owner", YEAR).lead).toBe(`Blended margin is ${margin}% at list price.`);
    expect(answer("cost", wines, "owner", YEAR).lead).toContain(usd.format(cost));
    expect(answer("cost", wines, "owner", YEAR).wines[0].bottles * answer("cost", wines, "owner", YEAR).wines[0].cost)
      .toBe(Math.max(...held.map((w) => w.bottles * w.cost)));
  });

  it("falls back when the question is outside what the list knows", () => {
    const result = answer("zzqx vortex", wines, "manager", YEAR);
    expect(result.lead).toBe("That one is outside what the list can answer.");
    expect(result.wines).toHaveLength(0);
    expect(result.next).toBeUndefined();
  });

  it("answers a bin token with that bin", () => {
    const result = answer("What is in b04?", wines, "manager", YEAR);
    const w = byBin("B04");
    expect(result.focus).toBe("bin");
    expect(result.wines).toEqual([w]);
    expect(result.lead).toBe(`Bin B04 holds the ${label(w)}.`);
    expect(result.detail).toContain(`${w.remaining} ml open`);
  });

  it("recognises an open bottle and a wine that is not ready yet", () => {
    expect(answer("What pairs with duck?", wines, "staff", YEAR).lead).toContain("already open");
    expect(answer("What pairs with aubergine bake?", wines, "collector", YEAR).lead).toContain("outside its window");
    expect(answer("What pairs with clams?", wines, "owner", YEAR).lead).toBe(`Open the ${label(byBin("B01"))} from bin B01.`);
  });

  it("lists low stock with empty bins first", () => {
    const result = answer("What is running low?", wines, "manager", YEAR);
    expect(result.wines.every((w) => w.bottles <= 2)).toBe(true);
    expect(result.wines[0].bottles).toBe(0);
    expect(result.next).toBe("count");
  });

  it("does not return every wine for an unknown label", () => {
    expect(answer("How many bottles of Zzyzx?", wines, "manager", YEAR).wines).toHaveLength(0);
  });

  it("finds a wine by name and reports its bin", () => {
    const w = byBin("C04");
    const result = answer(`Where is the ${w.name}?`, wines, "staff", YEAR);
    expect(result.lead).toBe(`The ${label(w)} is in bin C04.`);
  });

  it("counts the wines in their window for the year passed in", () => {
    const ready = wines.filter((w) => (w.bottles > 0 || w.remaining > 0) && w.from <= YEAR && YEAR <= w.until);
    const result = answer("What is ready to drink now?", wines, "collector", YEAR);
    expect(result.focus).toBe("window");
    expect(result.wines).toHaveLength(ready.length);
    expect(result.lead).toContain(`window in ${YEAR}`);
  });

  it("routes only to screens the role can reach", () => {
    expect(answer("What is open by the glass?", wines, "staff", YEAR).next).toBe("service");
    expect(answer("margin", wines, "collector", YEAR).next).toBe("insights");
    expect(answer("margin", wines, "owner", YEAR).next).toBe("overview");
  });

  it("describes windows relative to the current year", () => {
    expect(windowText(byBin("B03"), YEAR)).toBe(`Window closed in ${YEAR - 2}`);
    expect(windowText(byBin("A04"), YEAR)).toBe(`Hold until ${YEAR + 2}`);
    expect(windowText(byBin("A01"), YEAR)).toBe("Last year of its window");
    expect(windowText(byBin("A02"), YEAR)).toBe(`Drink now through ${YEAR + 3}`);
  });
});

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
    for (const query of ["What is the margin?", "What is the stock worth at cost?", "What did my cellar cost?"]) {
      const result = answer(query, wines, "staff", YEAR);
      expect(result.wines).toHaveLength(0);
      expect(`${result.lead} ${result.detail ?? ""}`).not.toContain("$");
      expect(result.focus).toBe("value");
    }
  });

  it("promises staff no price that is not on screen", () => {
    const result = answer("What is the stock worth at cost?", wines, "staff", YEAR);
    expect(`${result.lead} ${result.detail ?? ""}`).not.toMatch(/shows its list|list and glass price/);
  });

  it("works out margin and cost for owners from sealed stock", () => {
    const held = wines.filter((w) => w.bottles > 0);
    const cost = held.reduce((n, w) => n + w.bottles * w.cost, 0);
    const list = held.reduce((n, w) => n + w.bottles * w.price, 0);
    const margin = Math.round((100 * (list - cost)) / list);
    expect(answer("margin", wines, "owner", YEAR).lead).toBe(`Sealed stock carries a ${margin}% margin at list price.`);
    expect(answer("cost", wines, "owner", YEAR).lead).toContain(usd.format(cost));
    const top = answer("cost", wines, "owner", YEAR).wines[0];
    expect(top.bottles * top.cost).toBe(Math.max(...held.map((w) => w.bottles * w.cost)));
  });

  it("falls back when the question is outside what the list knows", () => {
    const result = answer("zzqx vortex", wines, "manager", YEAR);
    expect(result.lead).toBe("The sample list has no answer for that.");
    expect(result.wines).toHaveLength(0);
    expect(result.next).toBeUndefined();
  });

  it("answers a bin token with that bin", () => {
    const result = answer("What is in b5?", wines, "manager", YEAR);
    const w = byBin("B5");
    expect(result.focus).toBe("bin");
    expect(result.wines).toEqual([w]);
    expect(result.lead).toBe(`The ${label(w)} sits in bin B5.`);
    expect(result.detail).toContain(`an open one with ${w.remaining} ml`);
  });

  it("recognises an open bottle and a wine that is not ready yet", () => {
    expect(answer("What can I pour with octopus?", wines, "staff", YEAR).lead).toContain("is open already");
    expect(answer("Which bottle goes with duck?", wines, "collector", YEAR).lead).toContain("not in its drinking window");
    expect(answer("Which bottle goes with lamb?", wines, "owner", YEAR).lead).toContain("not in its drinking window");
    expect(answer("Which bottle goes with risotto?", wines, "owner", YEAR).lead).toBe(`Take the ${label(byBin("C3"))} from bin C3.`);
  });

  it("answers a food question about one named wine with its suggested match", () => {
    const w = byBin("D4");
    const result = answer(`What food suits the ${label(w)}?`, wines, "collector", YEAR);
    expect(result.focus).toBe("pairing");
    expect(result.wines).toEqual([w]);
    expect(result.lead).toBe(`Try the ${label(w)} alongside venison sausages.`);
  });

  it("lists low stock with empty bins first", () => {
    const result = answer("Which wines are close to running out?", wines, "manager", YEAR);
    expect(result.wines.every((w) => w.bottles <= 2)).toBe(true);
    expect(result.wines[0].bottles).toBe(0);
    expect(result.next).toBe("count");
  });

  it("does not return every wine for an unknown label", () => {
    expect(answer("How many bottles of Zzyzx?", wines, "manager", YEAR).wines).toHaveLength(0);
  });

  it("finds a wine by name and reports its bin", () => {
    const w = byBin("D3");
    const result = answer(`Which bin holds the ${w.name}?`, wines, "staff", YEAR);
    expect(result.lead).toBe(`Bin D3 holds the ${label(w)}.`);
  });

  it("counts the wines in their window for the year passed in", () => {
    const ready = wines.filter((w) => (w.bottles > 0 || w.remaining > 0) && w.from <= YEAR && YEAR <= w.until);
    const result = answer("What should I drink this year?", wines, "collector", YEAR);
    expect(result.focus).toBe("window");
    expect(result.wines).toHaveLength(ready.length);
    expect(result.lead).toBe(`${ready.length} wines are good to drink in ${YEAR}.`);
  });

  it("routes only to screens the role can reach", () => {
    expect(answer("Which bottles are open for pouring?", wines, "staff", YEAR).next).toBe("service");
    expect(answer("margin", wines, "collector", YEAR).next).toBe("insights");
    expect(answer("margin", wines, "owner", YEAR).next).toBe("overview");
  });

  it("describes windows relative to the current year", () => {
    expect(windowText(byBin("B1"), YEAR)).toBe(`Past its best since ${YEAR}`);
    expect(windowText(byBin("C2"), YEAR)).toBe(`Rest it until ${YEAR + 3}`);
    expect(windowText(byBin("A5"), YEAR)).toBe("Final year to drink it");
    expect(windowText(byBin("A4"), YEAR)).toBe(`Good to drink until ${YEAR + 4}`);
  });
});

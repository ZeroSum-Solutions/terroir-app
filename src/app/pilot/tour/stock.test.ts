import { describe, expect, it } from "vitest";
import { sampleCellar } from "./sample-cellar";
import { proposal } from "./stock";
import type { TourWine } from "./types";

const wine = (over: Partial<TourWine> = {}): TourWine => ({
  id: "X01", bin: "X01", name: "Test Red", producer: "Sample Test Estate", vintage: 2020,
  grape: "Merlot", region: "Test Region", country: "Testland", colour: "red",
  bottles: 5, cost: 10, price: 30, glass: 8, remaining: 300, from: 2022, until: 2030,
  note: "Test note.", pairing: "Test dish", ...over,
});

describe("stock proposal", () => {
  it("previews a pour without changing the input", () => {
    const list = [wine()];
    const change = proposal(list, "X01", "pour", 125)!;
    expect(change.next).toMatchObject({ remaining: 175, bottles: 5 });
    expect(change.wine).toBe(list[0]);
    expect(list[0].remaining).toBe(300);
    expect(change.title).toBe("Pour 125 ml?");
    expect(change.receipt).toBe("125 ml poured");
    expect(change.summary).toBe("300 ml → 175 ml left");
  });

  it("allows pouring exactly what is left but not more or nothing", () => {
    expect(proposal([wine()], "X01", "pour", 300)?.next.remaining).toBe(0);
    expect(proposal([wine()], "X01", "pour", 301)).toBeNull();
    expect(proposal([wine()], "X01", "pour", 0)).toBeNull();
    expect(proposal([wine({ remaining: 0 })], "X01", "pour", 1)).toBeNull();
  });

  it("opens a sealed bottle only when nothing is open", () => {
    const opened = proposal([wine({ remaining: 0 })], "X01", "open", 1)!;
    expect(opened.next).toMatchObject({ bottles: 4, remaining: 750 });
    expect(opened.summary).toBe("5 → 4 sealed · 750 ml open");
    expect(proposal([opened.next], "X01", "open", 1)).toBeNull();
    expect(proposal([wine({ remaining: 0, bottles: 0 })], "X01", "open", 1)).toBeNull();
    expect(proposal([wine({ remaining: 0 })], "X01", "open", 2)).toBeNull();
  });

  it("logs one sealed bottle and leaves the open one alone", () => {
    const change = proposal([wine()], "X01", "drink", 1)!;
    expect(change.next).toMatchObject({ bottles: 4, remaining: 300 });
    expect(change.summary).toBe("5 → 4 sealed");
    expect(proposal([wine()], "X01", "drink", 2)).toBeNull();
    expect(proposal([wine({ bottles: 0 })], "X01", "drink", 1)).toBeNull();
  });

  it("sets a new count only when it differs and stays in range", () => {
    expect(proposal([wine()], "X01", "count", 0)?.next).toMatchObject({ bottles: 0, remaining: 300 });
    expect(proposal([wine()], "X01", "count", 9999)?.next.bottles).toBe(9999);
    expect(proposal([wine()], "X01", "count", 5)).toBeNull();
    for (const amount of [-1, NaN, 1.5, 10000, Infinity]) {
      expect(proposal([wine()], "X01", "count", amount)).toBeNull();
    }
  });

  it("rejects unknown ids and unknown actions", () => {
    expect(proposal([wine()], "missing", "drink", 1)).toBeNull();
    expect(proposal([wine()], "X01", "sell" as never, 1)).toBeNull();
  });

  it("works against the sample cellar", () => {
    const wines = sampleCellar(2026);
    const open = wines.find((w) => w.remaining > 0)!;
    const sealed = wines.find((w) => w.remaining === 0 && w.bottles > 0)!;
    expect(proposal(wines, open.id, "pour", open.remaining)?.next.remaining).toBe(0);
    expect(proposal(wines, open.id, "open", 1)).toBeNull();
    expect(proposal(wines, sealed.id, "open", 1)?.next).toMatchObject({
      bottles: sealed.bottles - 1, remaining: 750,
    });
  });
});

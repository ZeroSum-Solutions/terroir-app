import { describe, expect, it } from "vitest";

import { briefCardSchema } from "./contract";
import { runningLowCard, type RunningLowInput } from "./running-low";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Wine = RunningLowInput["wines"][number];
const wine = (n: number, onHand: number | null, minPackages = 6, extra: Partial<Wine> = {}): Wine =>
  ({ packageId: id(n), label: `Wine ${n}`, packageKind: "bottle", minPackages, levelVersion: 1, onHand, ...extra });
const run = (...wines: Wine[]) => runningLowCard({ venueId: id(99), observedAt: "2026-12-22T18:00:00.000Z", wines });
const card = (...wines: Wine[]) => briefCardSchema.parse(run(...wines));

describe("running_low", () => {
  it("shows on hand, level and shortfall below the level, and nothing at or above it", () => {
    expect(card(wine(1, 2), wine(2, 6), wine(3, 9))).toMatchObject({
      kind: "running_low", title: "1 wine is below the number you keep", action: { path: "/pilot/service" },
      evidence: [{ subjectId: id(1), label: "Wine 1", detail: "2 sealed bottles left, you keep at least 6 · 4 short" }],
    });
    expect(run(wine(2, 6), wine(3, 9))).toBeNull();
    expect(run()).toBeNull();
  });
  it("shows a wine at zero", () => {
    expect(card(wine(1, 0, 1)).evidence[0].detail).toBe("0 sealed bottles left, you keep at least 1 · 1 short");
  });
  it("lists the five most short and counts the rest", () => {
    const short = card(...[1, 2, 3, 4, 5, 6, 7].map((n) => wine(n, 0, n)));
    expect(short.evidence.map((item) => item.subjectId)).toEqual([7, 6, 5, 4, 3].map(id));
    expect(short.title).toBe("7 wines are below the number you keep");
    expect(short.detail).toContain("Showing the 5 most short, and 2 more are below.");
  });
  it("changes its key with the count or the level version of any short wine, also one it does not list", () => {
    const wines = [1, 2, 3, 4, 5, 6].map((n) => wine(n, 0, n + 1));
    const key = card(...wines).key;
    expect(card(...[...wines].reverse()).key).toBe(key);
    expect(card(...wines, wine(8, 9)).key).toBe(key);
    expect(card(wine(1, 1, 2), ...wines.slice(1)).key).not.toBe(key);
    expect(card(wine(1, 0, 2, { levelVersion: 2 }), ...wines.slice(1)).key).not.toBe(key);
  });
  it("changes its key when the stock of a wine stops or starts being known", () => {
    const low = wine(1, 2);
    const keys = [card(low, wine(2, 9)), card(low, wine(2, null)), card(low, wine(3, null)), card(low, wine(2, null, 6, { levelVersion: 2 }))].map((item) => item.key);
    expect(new Set(keys).size).toBe(4);
    expect(card(wine(2, null), low).key).toBe(keys[1]);
  });
  it("never turns unknown stock into a number or into silence", () => {
    expect(run(wine(1, null), wine(2, 9))).toBe("inconclusive");
    const mixed = card(wine(1, null), wine(2, 1));
    expect(mixed.evidence.map((item) => item.subjectId)).toEqual([id(2)]);
    expect(mixed.detail).toContain("Stock isn't known for 1 other wine you keep.");
  });
  it("offers no order, supplier or cost", () => {
    expect(JSON.stringify(card(wine(1, 2)))).not.toMatch(/supplier|cost|price|reorder|\$/i);
  });
});

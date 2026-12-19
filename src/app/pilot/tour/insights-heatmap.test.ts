import { describe, expect, it } from "vitest";
import { MAX_TINT, tintStep } from "./insights-heatmap";

describe("table tint", () => {
  it("leaves an empty year untinted", () => {
    expect(tintStep(0, 12)).toBe(0);
    expect(tintStep(3, 0)).toBe(0);
  });

  it("stays light behind the number, so the number keeps its contrast", () => {
    expect(MAX_TINT).toBeLessThanOrEqual(30);
    expect(tintStep(1, 1000)).toBe(4);
    expect(tintStep(500, 1000)).toBe(14);
    expect(tintStep(1000, 1000)).toBe(MAX_TINT);
    expect(tintStep(2000, 1000)).toBe(MAX_TINT);
  });
});

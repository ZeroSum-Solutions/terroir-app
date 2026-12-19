import { describe, expect, it } from "vitest";
import { MIN_SHADE, shadeStep } from "./insights-heatmap";

describe("heatmap shade", () => {
  it("leaves an empty year unshaded", () => {
    expect(shadeStep(0, 12)).toBe(0);
    expect(shadeStep(3, 0)).toBe(0);
  });

  it("never draws a filled year lighter than the minimum step", () => {
    expect(MIN_SHADE).toBeGreaterThanOrEqual(50);
    expect(shadeStep(1, 1000)).toBe(MIN_SHADE);
    expect(shadeStep(500, 1000)).toBe(75);
    expect(shadeStep(1000, 1000)).toBe(100);
    expect(shadeStep(2000, 1000)).toBe(100);
  });
});

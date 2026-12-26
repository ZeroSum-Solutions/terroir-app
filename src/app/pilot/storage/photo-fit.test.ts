import { describe, expect, it } from "vitest";

import type { Corners } from "@/domains/pilot/storage/port";
import { firstEdge, onPhoto, openingAt, PHOTO_ONLY, placed, sideOfFirst, spotsOn, START, turned, viewOf, withCorner } from "./photo-fit";

const corners = (...points: [number, number][]) => points.map(([x, y]) => ({ x, y })) as Corners;
const row = (columns: number, more = {}) => ({ columns, holds: 1, pile: false, missing: [] as number[], height: 10, ...more });
const near = ({ x, y }: { x: number; y: number }) => [Math.round(x), Math.round(y)];

describe("a unit seen at an angle", () => {
  const angled = corners([1000, 500], [9000, 2500], [8000, 8000], [500, 9500]);

  it("has its corners where they were put, and its middle where the diagonals cross", () => {
    const at = onPhoto(angled);
    expect([at(0, 0), at(1, 0), at(1, 1), at(0, 1)].map(near)).toEqual(angled.map(near));
    const { x, y } = at(0.5, 0.5);
    const [a, b, c, d] = angled;
    for (const [one, other] of [[a, c], [b, d]]) expect((x - one.x) * (other.y - one.y) - (y - one.y) * (other.x - one.x)).toBeCloseTo(0, 3);
  });

  it("keeps a straight row straight", () => {
    const [from, middle, to] = [0, 0.3, 1].map((across) => onPhoto(angled)(across, 0.4));
    expect((middle.x - from.x) * (to.y - from.y) - (middle.y - from.y) * (to.x - from.x)).toBeCloseTo(0, 3);
  });

  it("shows what is further away smaller and closer together", () => {
    // The right side is further away: it is half as high as the left one.
    const spots = spotsOn([row(4)], corners([0, 0], [8000, 2500], [8000, 7500], [0, 10_000]), 1);
    const steps = spots.slice(1).map(({ x }, index) => x - spots[index].x);
    expect(steps[0]).toBeGreaterThan(steps[1]);
    expect(steps[1]).toBeGreaterThan(steps[2]);
    expect(spots.map(({ size }) => size)).toEqual(spots.map(({ size }) => size).sort((one, other) => other - one));
  });
});

describe("the openings on a photo", () => {
  it("lie in the middle of their part of the grid, in rows as high as they are, without the missing ones", () => {
    const spots = spotsOn([row(4, { missing: [2] }), row(2, { height: 30 })], corners([0, 0], [8000, 0], [8000, 8000], [0, 8000]), 1);
    expect(spots.map(({ row: one, column, x, y }) => [one, column, Math.round(x), Math.round(y)])).toEqual([[1, 1, 1000, 1000], [1, 3, 5000, 1000], [1, 4, 7000, 1000], [2, 1, 2000, 5000], [2, 2, 6000, 5000]]);
    expect(spots.map(({ size }) => Math.round(size))).toEqual([1400, 1400, 1400, 2800, 2800]);
  });

  it("have marks that fit in them on a photo of any shape", () => {
    const whole = corners([0, 0], [10_000, 0], [10_000, 10_000], [0, 10_000]);
    // Four openings, on a photo twice as high as it is wide and on one half as high.
    expect([2, 0.5].map((height) => Math.round(spotsOn([row(2), row(2)], whole, height)[0].size))).toEqual([3500, 1750]);
  });
});

describe("marks on a slanted photo", () => {
  it("stay inside their own opening", () => {
    const slanted = corners([0, 0], [6000, 6000], [9000, 10_000], [3000, 4500]);
    const [grid, height] = [[row(3), row(3)], 4 / 3];
    const at = onPhoto(slanted);
    for (const { row: one, column, x, y, size } of spotsOn(grid, slanted, height)) {
      const around = [at((column - 1) / 3, (one - 1) / 2), at(column / 3, (one - 1) / 2), at(column / 3, one / 2), at((column - 1) / 3, one / 2)];
      for (const [edge, from] of around.entries()) {
        const to = around[(edge + 1) % 4];
        const [across, down] = [to.x - from.x, (to.y - from.y) * height];
        // How far the middle is to the right of the edge, as you go around the opening.
        expect((across * (y - from.y) * height - down * (x - from.x)) / Math.hypot(across, down)).toBeGreaterThan(size / 2);
      }
    }
  });
});

describe("a press on the photo", () => {
  const angled = corners([1000, 500], [9000, 2500], [8000, 8000], [500, 9500]);
  const rows = [row(4, { missing: [2] }), row(3, { height: 30 }), row(1, { height: 5 })];

  it("finds the opening that lies there, on each side of every edge between two", () => {
    const at = onPhoto(angled);
    const near = 1e-6;
    const heights = [0, 10 / 45, 40 / 45, 1];
    for (const [index, { columns, missing }] of rows.entries()) {
      for (let column = 1; column <= columns; column += 1) {
        const [left, right] = [(column - 1) / columns + near, column / columns - near];
        const [top, bottom] = [heights[index] + near, heights[index + 1] - near];
        for (const point of [at(left, top), at(right, top), at(right, bottom), at(left, bottom), at((left + right) / 2, (top + bottom) / 2)]) {
          expect(openingAt(rows, angled, point)).toEqual(missing.includes(column) ? null : { row: index + 1, column });
        }
      }
    }
  });

  it("finds none beside the unit", () => {
    for (const [x, y] of [[0, 0], [7000, 1500], [1000, 499], [9001, 2500], [8001, 8001], [499, 9500], [10_000, 5000], [5000, 10_000], [20_000, 20_000], [-10_000, 5000]]) expect(openingAt(rows, angled, { x, y }), `${x},${y}`).toBeNull();
  });

  it("goes by the turned slots when the photo lies on its side", () => {
    expect([[8500, 2000], [8500, 8000], [1500, 2000]].map(([x, y]) => openingAt([row(2), row(2)], turned(START), { x, y }))).toEqual([{ row: 1, column: 1 }, { row: 1, column: 2 }, { row: 2, column: 1 }]);
  });
});

describe("a corner", () => {
  it("goes where it is put, in whole numbers and at most one photo away", () => {
    expect(withCorner(START, 0, { x: 1234.6, y: -20.4 })).toEqual([{ x: 1235, y: -20 }, ...START.slice(1)]);
    expect(withCorner(START, 2, { x: 90_000, y: 90_000 })![2]).toEqual({ x: 20_000, y: 20_000 });
    expect(withCorner(START, 0, { x: -90_000, y: -90_000 })![0]).toEqual({ x: -10_000, y: -10_000 });
  });

  it("goes nowhere that folds the slots over each other", () => {
    expect(withCorner(START, 0, { x: 9500, y: 9500 })).toBeNull();
    expect(withCorner(START, 1, { x: 500, y: 1000 })).toBeNull();
  });

  it("turns with the others: the first row runs along the right edge then, and four turns are none", () => {
    const once = turned(START);
    expect(onPhoto(once)(0.5, 0)).toEqual({ x: 9000, y: 5000 });
    expect(turned(turned(turned(once)))).toEqual(START);
  });

  it("says which side the first row is on, and each turn another one, also for a square that stands on its corner", () => {
    const sides = (shape: Corners, height = 1) => [shape, turned(shape), turned(turned(shape)), turned(turned(turned(shape)))].map((one) => sideOfFirst(one, height));
    expect(sides(START)).toEqual(["top", "right side", "bottom", "left side"]);
    // Long and low, and a little askew: the left end is higher than the middle of the upper edge.
    expect(sides(corners([600, 3500], [9400, 4900], [9200, 5900], [400, 4500]))).toEqual(["top", "right side", "bottom", "left side"]);
    // As steep as this only on a photo that is higher than wide.
    const steep = corners([3000, 1000], [7000, 3000], [5000, 3500], [1000, 1500]);
    expect([1, 2].map((height) => sides(steep, height)[0])).toEqual(["top", "right side"]);
    for (const shape of [corners([5000, 0], [10_000, 5000], [5000, 10_000], [0, 5000]), corners([0, 0], [6000, 6000], [9000, 10_000], [3000, 4500])]) expect(new Set(sides(shape)).size).toBe(4);
    // On a wide photo, where the rows alone, or one side alone, would name a side twice.
    for (const shape of [corners([5000, 0], [10_000, 5000], [5000, 10_000], [0, 5000]), corners([500, 9500], [9500, 2000], [9000, 6000], [7000, 9500])]) expect(new Set(sides(shape, 0.5)).size).toBe(4);
  });

  it("has a line along the first row, as long and as steep as on the photo", () => {
    // The photo is twice as high as it is wide, so 1500 of its height are as long as 3000 of its width.
    const { left, top, width, rotate } = firstEdge(corners([1000, 1000], [5000, 2500], [5000, 9000], [1000, 9000]), PHOTO_ONLY, 2);
    expect([left, top, width]).toEqual(["10%", "10%", "50%"]);
    expect(parseFloat(rotate)).toBeCloseTo(Math.atan2(3, 4));
    expect(rotate).toMatch(/rad$/);
  });
});

describe("the picture", () => {
  it("has room around the photo and around a corner outside it", () => {
    expect(viewOf(START)).toEqual({ left: -800, top: -800, right: 10_800, bottom: 10_800 });
    expect(viewOf(withCorner(START, 3, { x: -3000, y: 12_000 })!)).toEqual({ left: -3800, top: -800, right: 10_800, bottom: 12_800 });
  });

  it("stays as it is until a corner comes near its edge", () => {
    const before = viewOf(START);
    expect(viewOf(withCorner(START, 0, { x: -400, y: -400 })!, before)).toBe(before);
    expect(viewOf(withCorner(START, 0, { x: -401, y: 0 })!, before).left).toBe(-1201);
    expect(viewOf(withCorner(START, 0, { x: 1000, y: -401 })!, before).top).toBe(-1201);
    expect(viewOf(withCorner(START, 1, { x: 10_401, y: 1000 })!, before).right).toBe(11_201);
    expect(viewOf(withCorner(START, 2, { x: 9000, y: 10_401 })!, before).bottom).toBe(11_201);
  });

  it("puts a point at its share of the width and height", () => {
    expect(placed({ x: 2500, y: 10_000 }, PHOTO_ONLY)).toEqual({ left: "25%", top: "100%" });
    expect(placed({ x: 0, y: -1000 }, { left: -3000, top: -1000, right: 12_000, bottom: 19_000 })).toEqual({ left: "20%", top: "0%" });
  });
});

import { afterEach, expect, it } from "vitest";

import type { Row } from "@/domains/pilot/storage/port";
import { cleanup, mount } from "@/test/render";
import { RackModel } from "./rack-model";

afterEach(cleanup);
const row = (columns: number, more: Partial<Row> = {}): Row => ({ columns, holds: 1, pile: false, missing: [], height: 10, ...more });
async function model(rows: Row[], lit?: { row: number; column: number }[]) {
  const shown = await mount(<RackModel rows={rows} lit={lit} />);
  const box = shown.firstElementChild as HTMLElement;
  return { box, shelves: [...box.children] as HTMLElement[] };
}

it("draws every row with its openings, its height and its gaps", async () => {
  const { box, shelves } = await model([row(6), row(4, { missing: [2], height: 15 }), row(3, { holds: 8, pile: true, height: 15 })]);
  expect(box.getAttribute("aria-hidden")).toBe("true");
  expect(shelves.map(({ style, dataset }) => [style.getPropertyValue("--columns"), style.flexGrow, dataset.pile])).toEqual([["6", "10", undefined], ["4", "15", undefined], ["3", "15", "true"]]);
  expect(shelves.map(({ children }) => [...children].map((gap) => (gap as HTMLElement).style.left))).toEqual([[], ["37.5%"], []]);
  // Six openings wide, and as high as four.
  expect(parseFloat(box.style.aspectRatio)).toBe(1.5);
  // As wide as its widest row, wherever that is.
  expect(parseFloat((await model([row(3), row(6), row(6)])).box.style.aspectRatio)).toBe(2);
});

it("stays a picture when the unit is one long row or one column", async () => {
  for (const [rows, shape] of [[[row(30)], 3], [Array.from({ length: 20 }, () => row(1)), 0.5]] as const) expect(parseFloat((await model([...rows])).box.style.aspectRatio)).toBe(shape);
});

it("lights the slots it is given, each once, and none that the rows don't have", async () => {
  const { box } = await model([row(4), row(2, { missing: [1] })], [{ row: 1, column: 4 }, { row: 1, column: 4 }, { row: 2, column: 2 }, { row: 2, column: 1 }, { row: 2, column: 3 }, { row: 3, column: 1 }]);
  expect([...box.querySelectorAll<HTMLElement>("[data-lit]")].map(({ dataset, style }) => [dataset.lit, style.left])).toEqual([["1/4", "87.5%"], ["2/2", "75%"]]);
  const [gap, light] = (await model([row(4, { missing: [2] })], [{ row: 1, column: 4 }])).shelves[0].children;
  expect([gap.className, light.className]).toEqual([expect.stringContaining("none"), expect.stringContaining("light")]);
});

import { cornersSchema, type Corners, type Row } from "@/domains/pilot/storage/port";
import type { Opening } from "./slot-grid";

/**
 * Where the openings of a unit lie on a photo that was taken at an angle. As in `Corners`, `x` is in ten-thousandths of the photo's
 * width and `y` of its height, from the top left. A point can lie outside the photo.
 */
export type Point = Corners[number];
/** The part of the plane that is on the screen, in the same numbers. */
export type View = { left: number; top: number; right: number; bottom: number };
export const WHOLE = 10_000;
export const PHOTO_ONLY: View = { left: 0, top: 0, right: WHOLE, bottom: WHOLE };
export const CORNER_NAMES = ["top left", "top right", "bottom right", "bottom left"] as const;

/** For a photo that nobody has fitted yet: a little inside its edges, where every corner can be seen. */
export const START: Corners = [{ x: 1_000, y: 1_000 }, { x: 9_000, y: 1_000 }, { x: 9_000, y: 9_000 }, { x: 1_000, y: 9_000 }];

/** How fast the unit goes away from where the photo was taken, along its rows and down its side. */
function depth([a, b, c, d]: Corners): [number, number] {
  const from = (one: Point, other: Point) => ({ x: one.x - other.x, y: one.y - other.y });
  const [right, below, rest] = [from(b, c), from(d, c), from(from(a, b), from(d, c))];
  // Never 0: `canHoldGrid` refuses a shape whose corners don't turn.
  const turn = right.x * below.y - right.y * below.x;
  return [(rest.x * below.y - rest.y * below.x) / turn, (right.x * rest.y - right.y * rest.x) / turn];
}
/**
 * The view of the grid from where the photo was taken: `across` and `down` run from 0 to 1 over the unit as you face it, and what is
 * further away comes out smaller. It is the one projective map that takes the corners of a square to these four.
 */
export function onPhoto(corners: Corners): (across: number, down: number) => Point {
  const [a, b, , d] = corners;
  const [g, h] = depth(corners);
  return (across, down) => {
    const far = 1 + g * across + h * down;
    const along = (axis: "x" | "y") => (a[axis] + (b[axis] * (1 + g) - a[axis]) * across + (d[axis] * (1 + h) - a[axis]) * down) / far;
    return { x: along("x"), y: along("y") };
  };
}

export type Spot = Opening & Point & { /** How wide a circle in the opening can be, in the numbers of `x`. */ size: number };
/** How much of an opening its mark covers. */
const FILLED = 0.7;
/** The middle of every opening on the photo. `height` is how high the photo is for its width. Each row is as wide as the unit, like on the picture of the slots. */
export function spotsOn(rows: readonly Row[], corners: Corners, height: number): Spot[] {
  const at = onPhoto(corners);
  const total = rows.reduce((sum, row) => sum + row.height, 0);
  /** How far a point is from the line through two others. */
  const beside = ({ x, y }: Point, one: Point, other: Point) => {
    const [across, down] = [other.x - one.x, (other.y - one.y) * height];
    return Math.abs(across * (y - one.y) * height - down * (x - one.x)) / Math.hypot(across, down);
  };
  let above = 0;
  return rows.flatMap((row, index) => {
    const [top, bottom] = [above / total, (above + row.height) / total];
    above += row.height;
    return Array.from({ length: row.columns }, (_, column) => column + 1).filter((column) => !row.missing.includes(column)).map((column) => {
      const [left, right] = [(column - 1) / row.columns, column / row.columns];
      const middle = at((left + right) / 2, (top + bottom) / 2);
      const around = [at(left, top), at(right, top), at(right, bottom), at(left, bottom)];
      const size = FILLED * 2 * Math.min(...around.map((one, edge) => beside(middle, one, around[(edge + 1) % 4])));
      return { row: index + 1, column, ...middle, size };
    });
  });
}

/** The opening under a point on the photo: the same view the other way round. There is none beside the unit, or where the row has a gap. */
export function openingAt(rows: readonly Row[], corners: Corners, { x, y }: Point): Opening | null {
  const [a, b, , d] = corners;
  const [g, h] = depth(corners);
  const [right, below] = [{ x: b.x * (1 + g) - a.x - g * x, y: b.y * (1 + g) - a.y - g * y }, { x: d.x * (1 + h) - a.x - h * x, y: d.y * (1 + h) - a.y - h * y }];
  const turn = right.x * below.y - right.y * below.x;
  const [across, down] = [((x - a.x) * below.y - (y - a.y) * below.x) / turn, (right.x * (y - a.y) - right.y * (x - a.x)) / turn];
  if (!(across >= 0 && across < 1 && down >= 0 && down < 1)) return null;
  let left = down * rows.reduce((sum, row) => sum + row.height, 0);
  const index = rows.findIndex(({ height }) => (left -= height) < 0);
  if (index < 0) return null;
  const column = Math.floor(across * rows[index].columns) + 1;
  return rows[index].missing.includes(column) ? null : { row: index + 1, column };
}

const between = (value: number, least: number, most: number) => Math.min(Math.max(value, least), most);
/** The corners with one of them somewhere else, as near to that as a corner can be, or null when no grid fits between them then. */
export function withCorner(corners: Corners, which: number, to: Point): Corners | null {
  const moved = corners.map((corner, index) => (index === which ? { x: Math.round(between(to.x, -WHOLE, 2 * WHOLE)), y: Math.round(between(to.y, -WHOLE, 2 * WHOLE)) } : corner));
  const checked = cornersSchema.safeParse(moved);
  return checked.success ? checked.data : null;
}
/** A quarter turn clockwise, for a photo that lies on its side: the same shape, with the first row along its right edge. */
export const turned = ([a, b, c, d]: Corners): Corners => [b, c, d, a];
/**
 * Which side of the photo the first row runs along, by the way that the rows and the columns run together. So each turn takes it to the
 * next side, however slanted or narrow the shape is. `height` is how high the photo is for its width.
 */
export function sideOfFirst([a, b, c, d]: Corners, height: number): string {
  const [rowX, rowY] = [b.x - a.x + c.x - d.x, (b.y - a.y + c.y - d.y) * height];
  const [columnX, columnY] = [d.x - a.x + c.x - b.x, (d.y - a.y + c.y - b.y) * height];
  // The columns turned back by a quarter run like the rows.
  const quarters = Math.round(Math.atan2(rowY - columnX, rowX + columnY) / (Math.PI / 2));
  return ["top", "right side", "bottom", "left side"][(quarters + 4) % 4];
}

/** Room around what is on the screen, so that a finger can take hold of every corner. */
const ROOM = 800;
/** The photo and the corners outside it. It stays as it was while the corners are well inside it, so the picture doesn't move with every step. */
export function viewOf(corners: Corners, before?: View): View {
  const inside = ({ x, y }: Point, { left, top, right, bottom }: View, room: number) => x >= left + room && x <= right - room && y >= top + room && y <= bottom - room;
  if (before && corners.every((corner) => inside(corner, before, ROOM / 2))) return before;
  const [across, down] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  return { left: Math.min(0, ...across) - ROOM, top: Math.min(0, ...down) - ROOM, right: Math.max(WHOLE, ...across) + ROOM, bottom: Math.max(WHOLE, ...down) + ROOM };
}
/** Where a point stands on the screen, as the `left` and `top` of a style. */
export const placed = ({ x, y }: Point, { left, top, right, bottom }: View) => ({ left: `${((x - left) / (right - left)) * 100}%`, top: `${((y - top) / (bottom - top)) * 100}%` });
/** The upper edge of the first row as a line on the screen. `height` is how high the photo is for its width. */
export function firstEdge([a, b]: Corners, view: View, height: number) {
  const [across, down] = [b.x - a.x, (b.y - a.y) * height];
  return { ...placed(a, view), width: `${(Math.hypot(across, down) / (view.right - view.left)) * 100}%`, rotate: `${Math.atan2(down, across)}rad` };
}

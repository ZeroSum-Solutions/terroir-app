import { describe, expect, it } from "vitest";

import { STORAGE_COLUMNS_MAX, STORAGE_ROWS_MAX, type Row } from "@/domains/pilot/storage/port";
import { addRow, asBefore, outcome, removeRow, setHolds, toggleGap, toSend, widenAll, widenOne } from "./row-edits";

const row = (patch: Partial<Row> = {}): Row => ({ columns: 4, holds: 1, pile: false, missing: [], height: 10, ...patch });
const at = (one: number, column: number, place: number | null = 1) => ({ row: one, column, place });
const none = { takesOut: 0, tooFull: null, tooMany: false };

it("leaves every bottle where it is when nothing changes", () => {
  const rows = [row({ missing: [2] }), row({ holds: 2 }), row({ holds: 12, pile: true })];
  expect(outcome(rows, asBefore(rows), [at(1, 1), at(2, 4, 2), at(3, 1, null), at(3, 1, null)])).toMatchObject({ ...none, slots: 3 + 8 + 48 });
});

describe("one opening more or fewer at an end", () => {
  const before = [row({ missing: [2] }), row()];
  const start = asBefore(before);
  it("keeps every bottle in its opening when one comes on the left, and its number goes up", () => {
    const after = widenOne(start, 1, "left", 1);
    expect(after).toEqual([{ ...row({ columns: 5, missing: [3] }), from: { row: 1, shift: 1 } }, start[1]]);
    expect(outcome(before, after, [at(1, 1), at(1, 4), at(2, 1)])).toMatchObject({ ...none, slots: 8 });
  });
  it("takes out only what stood at the end that goes", () => {
    const bottles = [at(1, 1), at(1, 3), at(1, 4)];
    expect(outcome(before, widenOne(start, 1, "left", -1), bottles).takesOut).toBe(1);
    expect(outcome(before, widenOne(start, 1, "right", -1), bottles).takesOut).toBe(1);
    expect(outcome(before, widenOne(widenOne(start, 1, "left", -1), 1, "left", 1), bottles).takesOut).toBe(0);
  });
  it("moves a gap with its row, and drops the one that goes", () => {
    expect(widenOne(start, 1, "left", -1)[0].missing).toEqual([1]);
    expect(widenOne(widenOne(start, 1, "left", -1), 1, "left", -1)[0].missing).toEqual([]);
  });
  it("does nothing to a row that would have no opening left, or too many", () => {
    const small = asBefore([row({ columns: 1 }), row({ columns: 3, missing: [1, 2] }), row({ columns: STORAGE_COLUMNS_MAX })]);
    expect(widenOne(small, 1, "left", -1)).toEqual(small);
    expect(widenOne(small, 2, "right", -1)).toEqual(small);
    expect(widenOne(small, 3, "left", 1)).toEqual(small);
  });
  it("lets go of the old row once none of its openings is left", () => {
    let rows = asBefore([row()]);
    for (let i = 0; i < STORAGE_COLUMNS_MAX; i += 1) rows = widenOne(widenOne(rows, 1, "left", 1), 1, "right", -1);
    expect(toSend(rows)).toEqual([{ ...row(), from: null }]);
    expect(outcome([row()], rows, [at(1, 1), at(1, 4)]).takesOut).toBe(2);
  });
  it("finds the bottles again when a row comes back from that far", () => {
    const wide = [row({ columns: STORAGE_COLUMNS_MAX })];
    let rows = asBefore(wide);
    for (let i = 0; i < STORAGE_COLUMNS_MAX - 1; i += 1) rows = widenOne(rows, 1, "left", -1);
    rows = widenOne(widenOne(rows, 1, "right", 1), 1, "left", -1);
    expect(toSend(rows)[0].from).toBeNull();
    for (let i = 0; i < STORAGE_COLUMNS_MAX; i += 1) rows = widenOne(rows, 1, "left", 1);
    // One opening came on the right, so there is room for all but the first of the old ones.
    expect(toSend(rows)[0].from).toEqual({ row: 1, shift: -1 });
    expect(outcome(wide, rows, [at(1, 2), at(1, STORAGE_COLUMNS_MAX)]).takesOut).toBe(0);
  });
  it("does it to every row or to none", () => {
    expect(widenAll(start, "right", 1).map(({ columns }) => columns)).toEqual([5, 5]);
    const uneven = asBefore([row(), row({ columns: 1 })]);
    expect(widenAll(uneven, "right", -1)).toBe(uneven);
  });
  it("gives a new row no bottles to follow", () => {
    expect(widenOne(addRow(start, 1, "above"), 1, "left", 1)[0].from).toBeNull();
  });
});

describe("one opening", () => {
  it("goes, comes back, and is never the last of its row", () => {
    const start = asBefore([row({ columns: 3, missing: [3] })]);
    const one = toggleGap(start, 1, 1);
    expect(one[0].missing).toEqual([1, 3]);
    expect(toggleGap(one, 1, 2)).toEqual(one);
    expect(toggleGap(one, 1, 1)).toEqual(start);
  });
});

it("says how many bottles each opening of the new rows has", () => {
  const before = [row(), row({ holds: 12, pile: true })];
  const { inside } = outcome(before, widenOne(asBefore(before), 1, "left", 1), [at(1, 1), at(2, 3, null), at(2, 3, null)]);
  expect([inside(1, 1), inside(1, 2), inside(2, 3), inside(2, 4)]).toEqual([0, 1, 2, 0]);
});

describe("whole rows", () => {
  const before = [row(), row({ columns: 6 })];
  const start = asBefore(before);
  it("come above or below, like the row beside them, and the bottles go along", () => {
    const above = addRow(start, 2, "above");
    expect(above.map(({ columns, from }) => [columns, from?.row ?? null])).toEqual([[4, 1], [6, null], [6, 2]]);
    expect(addRow(start, 2, "below").map(({ from }) => from?.row ?? null)).toEqual([1, 2, null]);
    expect(outcome(before, above, [at(2, 6)]).takesOut).toBe(0);
  });
  it("take their bottles out when they go, but the last one stays", () => {
    expect(outcome(before, removeRow(start, 1), [at(1, 1), at(1, 2), at(2, 1)]).takesOut).toBe(2);
    expect(removeRow(removeRow(start, 1), 1)).toHaveLength(1);
  });
  it("stop at the most a unit can have", () => {
    const most = asBefore(Array.from({ length: STORAGE_ROWS_MAX }, () => row()));
    expect(addRow(most, 1, "below")).toBe(most);
  });
});

describe("what an opening holds", () => {
  it("takes out the bottles behind when a row gets less deep, and all when a pile becomes one", () => {
    const before = [row({ holds: 3 }), row({ holds: 12, pile: true })];
    const start = asBefore(before);
    expect(outcome(before, setHolds(start, 1, 1, false), [at(1, 1, 1), at(1, 1, 2), at(1, 1, 3)]).takesOut).toBe(2);
    expect(outcome(before, setHolds(start, 2, 3, false), [at(2, 1, null), at(2, 1, null)]).takesOut).toBe(2);
  });
  it("names the pile that would have too many, also when bottles come from behind each other", () => {
    const before = [row({ holds: 12, pile: true }), row({ holds: 3 })];
    const start = asBefore(before);
    const three = [at(1, 2, null), at(1, 2, null), at(1, 2, null)];
    expect(outcome(before, setHolds(start, 1, 3, true), three).tooFull).toBeNull();
    expect(outcome(before, setHolds(start, 1, 2, true), three).tooFull).toEqual(at(1, 2, null));
    expect(outcome(before, setHolds(start, 2, 2, true), [at(2, 4, 1), at(2, 4, 2), at(2, 4, 3)]).tooFull).toEqual(at(2, 4, null));
  });
  it("counts the slots, and says when there are more than a unit can have", () => {
    const before = [row({ columns: 12, holds: 100, pile: true })];
    expect(outcome(before, asBefore(before), [])).toMatchObject({ ...none, slots: 1_200 });
    expect(outcome(before, widenAll(asBefore(before), "right", 1), [])).toMatchObject({ ...none, slots: 1_300, tooMany: true });
  });
});

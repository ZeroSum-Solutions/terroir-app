import { slotAfter, slotCount, STORAGE_COLUMNS_MAX, STORAGE_ROWS_MAX, STORAGE_SLOTS_MAX, type Address, type NewRow, type Row } from "@/domains/pilot/storage/port";

/** What a person can do to the rows of a unit. Each gives new rows, and leaves them as they were when it can't be done. */

export const asBefore = (rows: readonly Row[]): NewRow[] => rows.map((row, index) => ({ ...row, from: { row: index + 1, shift: 0 } }));

const change = (rows: NewRow[], row: number, edit: (one: NewRow) => NewRow) => rows.map((one, index) => (index === row - 1 ? edit(one) : one));

/** One opening more or fewer at an end. On the left, every bottle in the row keeps its opening, so its number goes up or down with it. */
export function widen(row: NewRow, end: "left" | "right", by: 1 | -1): NewRow {
  const columns = row.columns + by;
  const shift = end === "left" ? by : 0;
  const missing = row.missing.map((gap) => gap + shift).filter((gap) => gap >= 1 && gap <= columns);
  if (columns < 1 || columns > STORAGE_COLUMNS_MAX || missing.length >= columns) return row;
  return { ...row, columns, missing, from: row.from && { ...row.from, shift: row.from.shift + shift } };
}
/** The rows as they are sent. One that went so far along that no opening of the old row is in it any more is a new row. Until then it can come back. */
export const toSend = (rows: readonly NewRow[]): NewRow[] => rows.map((row) => (row.from && Math.abs(row.from.shift) >= STORAGE_COLUMNS_MAX ? { ...row, from: null } : row));
export const widenOne = (rows: NewRow[], row: number, end: "left" | "right", by: 1 | -1) => change(rows, row, (one) => widen(one, end, by));
/** Every row or none, so that what stands in one line stays in one line. */
export function widenAll(rows: NewRow[], end: "left" | "right", by: 1 | -1): NewRow[] {
  const next = rows.map((one) => widen(one, end, by));
  return next.some((one, index) => one === rows[index]) ? rows : next;
}

/** Takes an opening out of a row, or puts it back. A row keeps at least one. */
export const toggleGap = (rows: NewRow[], row: number, column: number) => change(rows, row, (one) => {
  const missing = one.missing.includes(column) ? one.missing.filter((gap) => gap !== column) : [...one.missing, column].sort((a, b) => a - b);
  return missing.length < one.columns ? { ...one, missing } : one;
});
export const setHolds = (rows: NewRow[], row: number, holds: number, pile: boolean) => change(rows, row, (one) => ({ ...one, holds, pile }));

/** A new row like the one beside it, above or below. */
export function addRow(rows: NewRow[], beside: number, where: "above" | "below"): NewRow[] {
  if (rows.length >= STORAGE_ROWS_MAX) return rows;
  const at = where === "above" ? beside - 1 : beside;
  return [...rows.slice(0, at), { ...rows[beside - 1], from: null }, ...rows.slice(at)];
}
export const removeRow = (rows: NewRow[], row: number) => (rows.length > 1 ? rows.filter((_, index) => index !== row - 1) : rows);

type Outcome<B> = { takesOut: number; /** The bottles that lose their slot. */ lost: B[]; slots: number; tooFull: Address | null; tooMany: boolean; /** The bottles in one opening of the new rows. */ inside: (row: number, column: number) => number };
/** What these rows do to the bottles that are in the unit now, and whether they can be saved. */
export function outcome<B extends Address>(before: readonly Row[], after: readonly NewRow[], bottles: readonly B[]): Outcome<B> {
  const going = bottles.map((bottle) => slotAfter(before, after, bottle));
  const filled = new Map<string, number>();
  let tooFull: Address | null = null;
  for (const to of going) {
    if (!to) continue;
    const key = `${to.row}/${to.column}`;
    filled.set(key, (filled.get(key) ?? 0) + 1);
    if (to.place === null && filled.get(key)! > after[to.row - 1].holds) tooFull ??= to;
  }
  const slots = slotCount(after);
  const lost = bottles.filter((_, index) => going[index] === null);
  return { takesOut: lost.length, lost, slots, tooFull, tooMany: slots > STORAGE_SLOTS_MAX, inside: (row, column) => filled.get(`${row}/${column}`) ?? 0 };
}

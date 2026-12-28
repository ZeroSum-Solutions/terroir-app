import type { Address, Corners, NewRow, Row, StoredBottle } from "./port";

/**
 * The storage rules as plain functions. The database applies the same ones, and `fake.ts` and the screens call these
 * through `port.ts`. Rows count from the top and columns from the left, as you face the unit. Both start at 1.
 */

/** How many slots these rows have. Every place in a pile counts. */
export function slotCount(rows: readonly Row[]): number {
  return rows.reduce((sum, { columns, missing, holds }) => sum + (columns - missing.length) * holds, 0);
}

/** Whether these rows have this slot. A pile has no order, so its bottles have no place number. */
export function hasSlot(rows: readonly Row[], { row, column, place }: Address): boolean {
  const at = rows[row - 1];
  if (!at || !Number.isInteger(column) || column < 1 || column > at.columns || at.missing.includes(column)) return false;
  return at.pile ? place === null : Number.isInteger(place) && place !== null && place >= 1 && place <= at.holds;
}

const DEPTHS: Readonly<Record<number, readonly string[]>> = { 2: ["front", "back"], 3: ["front", "middle", "back"] };
/** The words for a slot, for the screen, for a screen reader and for a bottle's history. Never only "C4": people read that in either order. */
export function slotName(rows: readonly Row[], { row, column, place }: Address): string {
  const depth = place === null ? undefined : DEPTHS[rows[row - 1]?.holds ?? 1]?.[place - 1];
  return `Row ${row}, column ${column}${depth ? `, ${depth}` : ""}`;
}

/**
 * Where a bottle is after its unit got new rows, or null when it loses its slot. A row takes its bottles along through
 * `from`. In a deep row, places count from the front. When a pile becomes any other row, every bottle in it loses its slot,
 * because a pile never said which one was in front.
 */
export function slotAfter(before: readonly Row[], after: readonly NewRow[], address: Address): Address | null {
  if (!hasSlot(before, address)) return null;
  const index = after.findIndex(({ from }) => from?.row === address.row);
  const row = after[index];
  if (!row?.from || (before[address.row - 1]?.pile && !row.pile)) return null;
  const moved = { row: index + 1, column: address.column + row.from.shift, place: row.pile ? null : address.place };
  return hasSlot(after, moved) ? moved : null;
}

/** 2% of the photo's width by 2% of its height, in the units of a corner. */
const SMALLEST_TURN = 200 * 200;
/**
 * Whether a grid can be drawn between these corners: the shape turns clockwise at each one, by at least that area. So a long
 * and very thin shape passes. They are the corners of the grid, so its top left may lie anywhere in a photo that was taken sideways.
 */
export function canHoldGrid(corners: Corners): boolean {
  return corners.every((corner, index) => {
    const [next, last] = [corners[(index + 1) % 4], corners[(index + 2) % 4]];
    return (next.x - corner.x) * (last.y - next.y) - (next.y - corner.y) * (last.x - next.x) >= SMALLEST_TURN;
  });
}

/** Combining accents, Hebrew points and Arabic vowel marks. */
const MARKS = /[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u064b-\u0655\u0670]/g;
/**
 * Without accents and in small letters, so "chateau" finds "Château". Hebrew points and Arabic vowel marks go too. Phones type a curly apostrophe, and a Greek sigma looks
 * different at the end of a word, so each has one form. In SQL: NFKD, drop the same marks, make U+2018, U+2019 and U+02BC an
 * apostrophe, `lower`, then make U+03C2 a U+03C3. `lower` needs a collation that knows
 * more than A to Z and no one language's own letters, so `und-x-icu` and not "C".
 */
export const folded = (text: string) => text.normalize("NFKD").replace(MARKS, "").replace(/[\u2018\u2019\u02bc]/g, "'")
  .toLowerCase().replace(/\u03c2/g, "\u03c3");
/** What a search looks through, and what lists are sorted by, then by bottle id. In SQL compared with `collate "C"`. */
export function searchText({ producerName, wineName, vintageKind, vintageYear }: StoredBottle): string {
  const vintage = vintageKind === "non_vintage" ? "NV" : vintageYear ?? "";
  return folded(`${producerName} ${wineName} ${vintage}`);
}
/** Every word of the search must be somewhere in the text, in any order. A search of accents alone has no word left, and matches every bottle. */
export function matchesSearch(bottle: StoredBottle, search: string): boolean {
  const text = searchText(bottle);
  return folded(search).split(/\s+/).every((word) => text.includes(word));
}

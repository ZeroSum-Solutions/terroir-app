import {
  searchText, slotName, STORAGE_ARRANGE_MAX, type Address, type Row, type StorageCommand, type StorageRead, type StoredBottle,
} from "@/domains/pilot/storage/port";
import type { Opening } from "./slot-grid";

/** What the page of a unit works out from what was read. */

export type InSlot = StorageRead<"unit">["bottles"][number];
export type Move = Extract<StorageCommand, { kind: "arrange" }>["moves"][number];

export const addressOf = ({ row, column, place }: Address): Address => ({ row, column, place });
export const openingName = ({ row, column }: Opening) => `Row ${row}, column ${column}`;
/** An opening for a few bottles that stand one behind the other. In a pile nobody can say which one is in front. */
export const isDeep = ({ holds, pile }: Pick<Row, "holds" | "pile">) => holds > 1 && !pile;
/** "Front", "Middle" or "Back", as `slotName` says it. */
export function depthName(rows: readonly Row[], address: Address): string {
  const word = slotName(rows, address).split(", ").at(-1)!;
  return word[0].toUpperCase() + word.slice(1);
}
const isAt = (one: Opening, at: Opening) => one.row === at.row && one.column === at.column;
export const sameSlot = (one: Address, other: Address) => isAt(one, other) && one.place === other.place;
/** The bottles in one opening, from the front to the back. In a pile, which has no order, by name. */
export const inOpening = (bottles: readonly InSlot[], at: Opening) => bottles.filter((one) => isAt(one, at))
  .sort((a, b) => (a.place ?? 0) - (b.place ?? 0) || wineWords(a.bottle).localeCompare(wineWords(b.bottle), "en"));

/** The free slots in one opening, from the front to the back. A free place in a pile has no number. */
function freeIn(row: Row, bottles: readonly InSlot[], at: Opening): Address[] {
  if (row.missing.includes(at.column)) return [];
  const here = inOpening(bottles, at);
  if (row.pile) return Array.from({ length: Math.max(row.holds - here.length, 0) }, () => ({ ...at, place: null }));
  return Array.from({ length: row.holds }, (_, index) => ({ ...at, place: index + 1 })).filter(({ place }) => !here.some((one) => one.place === place));
}
/** The free slots from this opening on: to the right, then row by row down. Only as many as one command can fill. */
export function freeFrom(rows: readonly Row[], bottles: readonly InSlot[], from: Opening): Address[] {
  const free: Address[] = [];
  for (let row = from.row; row <= rows.length && free.length < STORAGE_ARRANGE_MAX; row += 1) {
    for (let column = row === from.row ? from.column : 1; column <= rows[row - 1].columns && free.length < STORAGE_ARRANGE_MAX; column += 1) {
      free.splice(free.length, 0, ...freeIn(rows[row - 1], bottles, { row, column }));
    }
  }
  return free.slice(0, STORAGE_ARRANGE_MAX);
}
export const roomIn = (rows: readonly Row[], bottles: readonly InSlot[], at: Opening) => freeIn(rows[at.row - 1], bottles, at);

/** The opening that a change is about, for the focus: where the first bottle went, or where it was taken out. */
export const openingOf = ([{ from, to }]: readonly Move[]): Opening | null => to ?? from;
/** The moves that put everything back as it was. */
export const reversed = (moves: readonly Move[], unitId: string): Move[] => moves.map(({ bottleId, from, to }) => ({
  bottleId, from: to && { unitId, ...to }, to: from && addressOf(from),
}));

const size = (ml: number) => (ml === 750 ? "" : ml >= 1_000 ? `, ${ml / 1_000} L` : `, ${ml} ml`);
/** "Test producer, Test wine 2019, 1.5 L". The usual size is left out, and a vintage that nobody knows is said. */
export function wineWords({ producerName, wineName, vintageKind, vintageYear, volumeMl }: StoredBottle): string {
  const vintage = vintageKind === "non_vintage" ? " NV" : vintageYear === null ? ", vintage unknown" : ` ${vintageYear}`;
  return `${producerName}, ${wineName}${vintage}${size(volumeMl)}`;
}
const SHORT = 40;
/** The same for a line that has to stay small. It loses the middle: two wines can differ in the end of the name alone, or in the vintage or size. */
export function shortWords({ bottle }: { bottle: StoredBottle }): string {
  const name = `${bottle.producerName}, ${bottle.wineName}`;
  return name.length > SHORT ? `${name.slice(0, SHORT / 2 - 1).trimEnd()}…${name.slice(-SHORT / 2).trimStart()}${wineWords(bottle).slice(name.length)}` : wineWords(bottle);
}
/** The same wine, vintage and size together, in the order they came. The year can be corrected between two pages, so the newest row names them. */
export function byWine<T extends { bottle: StoredBottle }>(rows: readonly T[]): { packageId: string; words: string; rows: T[] }[] {
  const wines = new Map<string, { packageId: string; words: string; rows: T[] }>();
  for (const one of rows) {
    const { packageId } = one.bottle;
    wines.set(packageId, { packageId, words: wineWords(one.bottle), rows: [...wines.get(packageId)?.rows ?? [], one] });
  }
  // Recorded twice, it is still one wine to whoever reads the list. The words alone don't prove that: a name can have a comma in it.
  const named = new Map<string, { packageId: string; words: string; rows: T[] }>();
  for (const wine of wines.values()) {
    const { producerName, wineName, vintageKind, vintageYear, volumeMl } = wine.rows.at(-1)!.bottle;
    const same = JSON.stringify([producerName, wineName, vintageKind, vintageYear, volumeMl]);
    named.set(same, { ...(named.get(same) ?? wine), rows: [...named.get(same)?.rows ?? [], ...wine.rows] });
  }
  return [...named.values()];
}
/** Whether the next page can have more of a wine. The pages go by `searchText`, so two sizes of one wine stand mixed. */
export const goesOn = (wine: readonly { bottle: StoredBottle }[], all: readonly { bottle: StoredBottle }[]) => searchText(wine.at(-1)!.bottle) === searchText(all.at(-1)!.bottle);
/** What stands in the mark of an opening for more than one bottle. */
export const markOf = ({ holds, pile }: Pick<Row, "holds" | "pile">, inside: number) => (holds === 1 ? undefined : pile ? String(inside) : `${inside}/${holds}`);

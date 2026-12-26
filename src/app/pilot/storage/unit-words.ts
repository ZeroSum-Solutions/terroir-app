import { COLLECTION_LOCATION_SEPARATOR } from "@/domains/pilot/collection/contract";
import { slotCount, STORAGE_LOOKS, type Row, type StorageUnit } from "@/domains/pilot/storage/port";

/** The words the storage pages share. */

export const count = (n: number, one: string, more: string) => `${n.toLocaleString("en")} ${n === 1 ? one : more}`;
export const placeWords = (path: readonly string[]) => path.join(COLLECTION_LOCATION_SEPARATOR);
/** "Rack in Kitchen", and no more than the place for something that is none of these. */
export const whereWords = ({ look, place }: Pick<StorageUnit, "look" | "place">) => `${look === "other" ? "In" : `${STORAGE_LOOKS[look]} in`} ${placeWords(place.path)}`;
export const filledWords = ({ filled, rows }: Pick<StorageUnit, "filled" | "rows">) => `${filled.toLocaleString("en")} of ${count(slotCount(rows), "slot", "slots")} filled`;

/** "6 rows, 8 across", as far as all rows are the same. */
export function sizeWords(rows: readonly Row[]): string {
  const [{ columns, holds, pile }] = rows;
  const across = rows.every((row) => row.columns === columns) ? `, ${columns} across` : "";
  const even = rows.every((row) => row.holds === holds && row.pile === pile);
  const deep = !even ? "" : pile ? `, up to ${holds} bottles in each opening` : holds > 1 ? `, ${holds} deep` : "";
  return `${count(rows.length, "row", "rows")}${across}${deep}`;
}

export const unitHref = (tenantId: string, unitId: string) => `/pilot/storage/unit?${new URLSearchParams({ tenantId, id: unitId })}`;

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

/** How many bottles go in one opening. Short, because a small phone cuts the rest of a choice off. */
export const OPENINGS = { 1: "One bottle", 2: "Two deep", 3: "Three deep", pile: "A pile" } as const;
/** "3 bottles lose their slots and stay in Kitchen.", before a person changes or deletes a unit. */
export const losing = (bottles: number, path: readonly string[]) => `${count(bottles, "bottle loses its slot and stays", "bottles lose their slots and stay")} in ${placeWords(path)}.`;

export const storageHref = (tenantId: string) => `/pilot/storage?${new URLSearchParams({ tenantId })}`;
export const unitHref = (tenantId: string, unitId: string) => `/pilot/storage/unit?${new URLSearchParams({ tenantId, id: unitId })}`;
/** The page of a unit, with the slot of this bottle lit. */
export const foundHref = (tenantId: string, unitId: string, bottleId: string) => `${unitHref(tenantId, unitId)}&${new URLSearchParams({ bottle: bottleId })}`;
export const collectionHref = (tenantId: string) => `/pilot/collection?${new URLSearchParams({ tenantId })}`;

/** Why a link on the page was turned away. `open` is for what was not sent yet, or was refused and can still be put right. */
export function stayWords({ busy, unsure, problem }: { busy: boolean; unsure: boolean; problem: { code: string } | null }, open: string): string {
  if (busy) return "This is still being sent. Wait for the answer before you leave.";
  if (problem?.code === "STORAGE_UNIT_STALE") return "This was changed after you opened it, so it can’t be saved. Press See what is saved before you leave.";
  return unsure ? "We don’t know if this was saved. Send it again, or press See what is saved, before you leave." : open;
}

/** Where a person can put right why they may not add or change a unit now. */
export function wayOut(code: string): { href: string; label: string } | null {
  if (code === "PEOPLE_NOT_JOINED") return { href: "/pilot/people/join", label: "Join" };
  return code === "PEOPLE_AGE_NEEDED" || code === "PEOPLE_CONSENT_NEEDED" ? { href: "/pilot/people/me", label: "Open your profile" } : null;
}

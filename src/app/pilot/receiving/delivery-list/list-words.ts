import { deliveryIssues, wholeCount, type DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { packageWord } from "@/lib/pilot/package-words";
import type { SuggestionField } from "@/domains/pilot/receiving/match-rows";
import type { LookupCandidateView } from "../receiving-api";
import type { RowMatchView } from "./match-api";

export function vintageWord(candidate: LookupCandidateView): string {
  if (candidate.vintageKind === "year" && candidate.vintageYear !== null) return String(candidate.vintageYear);
  return candidate.vintageKind === "non_vintage" ? "non-vintage" : "vintage not given";
}
export function wineWords(candidate: LookupCandidateView): string {
  return `${candidate.producerName} ${candidate.wineName} · ${vintageWord(candidate)} · ${candidate.volumeMl} ml ${packageWord(candidate.packageKind, 1)}`;
}
export function countWords(row: DeliveryRow, count: string | number = row.accepted): string {
  return `${count} ${packageWord(row.candidate?.packageKind, count)}`;
}
export function winesWord(count: number): string { return count === 1 ? "1 wine" : `${count} wines`; }
export function rowsWord(rows: readonly number[]): string {
  const named = rows.length > 1 ? `${rows.slice(0, -1).join(", ")} and ${rows[rows.length - 1]}` : String(rows[0]);
  return `${rows.length === 1 ? "Row" : "Rows"} ${named}`;
}

const DIFFERS: Record<SuggestionField, string> = { producer: "producer", wine: "name", vintage: "vintage", size: "size", kind: "package" };
/** "Check the vintage and size", or null when the row and the wine agree. */
export function differsWords(differs: readonly SuggestionField[]): string | null {
  if (differs.length === 0) return null;
  const words = differs.map((field) => DIFFERS[field]);
  return `Not the same as the list: check the ${words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : words[0]}.`;
}

/** True when the last answer for this row lists its chosen wine more than once, also when it names the other copy. */
export function isChosenTwice(row: DeliveryRow, match: RowMatchView | null): boolean {
  const { candidate } = row;
  return candidate !== null && Boolean(match?.suggestions.some((item) => !item.confirmable && (item.candidate.packageId === candidate.packageId || item.candidate.canonicalIdentity === candidate.canonicalIdentity)));
}
export const isReady = (row: DeliveryRow) => row.status === "review" && deliveryIssues(row).length === 0;
/** Something about this row was already said to differ from the order, so "as ordered" would erase it. */
export function hasDifference(row: DeliveryRow): boolean {
  const planned = wholeCount(row.planned);
  return row.disposition !== "none" || row.note.trim() !== "" || (["arrived", "accepted"] as const).some((field) => row[field] !== "" && wholeCount(row[field]) !== planned)
    || row.excluded !== "" && row.excluded !== "0";
}
export function asOrdered(row: DeliveryRow): boolean { return row.status === "review" && wholeCount(row.planned) !== null && !hasDifference(row); }

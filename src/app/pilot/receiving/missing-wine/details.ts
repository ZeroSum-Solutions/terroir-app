import type { AddWinesResult, WineLine } from "@/domains/setup/onboarding-contract";
import { caseWord, packNotation, readDeliveryList, VOLUME, type NamedColumns } from "@/domains/pilot/receiving/delivery-import";
import type { DeliveryDraft, DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { nameLetters, normalizeIdentityText } from "@/domains/pilot/receiving/lookup";
import { readRowText, sameNames } from "@/domains/pilot/receiving/match-rows";
import { packageWord } from "@/lib/pilot/package-words";
import { isTruncatedLookup, type LookupCandidateView, type LookupResultView } from "../receiving-api";

/** The longest search the lookup route takes. */
const MAX_QUERY = 200;

/** What the delivery or the search says about a wine that is not on the wine list. */
export type MissingWineFacts = {
  /** The supplier's or the person's own words. */
  words: string;
  /** Only when the list has the producer and the wine in columns of their own. */
  named: NamedColumns | null;
  /** The row of a pasted list this came from. A single receipt has no row number the person could know. */
  row: Pick<DeliveryRow, "sourceRow" | "planned" | "sourceRef"> | null;
  /** The row says another wine came instead, so its words name the wine that did not come. */
  substituted: boolean;
  /** Wines like it are offered, so it is missing only if none of them is right. */
  offered: boolean;
};

export type AddedWine = AddWinesResult["wines"][number];
/** A wine on the list, whether it was just added or was there before. */
export type ListedWine = Pick<AddedWine, "producer" | "wine" | "vintageKind" | "vintageYear" | "volumeMl" | "packageId" | "approvalId">;
type Identity = Pick<WineLine, "producer" | "wine" | "vintageKind" | "volumeMl"> & { vintageYear?: number | null };

/**
 * Where one missing wine keeps its typing and request key. A row that becomes a substitution gets a place of its own:
 * what was typed before is the wine that did not come.
 */
export const slotFor = (venueId: string, place: string, substituted: boolean) => `missing:${venueId}:${place}${substituted ? ":instead" : ""}`;

/** The producer and wine columns of each row of a pasted list, by row number. */
export function namedColumns(draft: DeliveryDraft | null): ReadonlyMap<number, NamedColumns> {
  if (draft?.kind !== "csv") return new Map();
  return new Map(readDeliveryList(draft.sourceText).rows.flatMap((row) => row.named ? [[row.sourceRow, row.named] as const] : []));
}

/** A year in full or as '15, or a word for no vintage. */
const YEAR = /(?<!\d)(?:19|20)\d\d(?!\d)|(?<![\p{L}\d])['’‘]\d\d(?!\d)|\b(?:n[./]?v|non[ -]?vintage)\b/iu;
/** A bottle size by its name, or as a number of litres or millilitres without the unit. "Imperial" is left out: it is also part of names. */
const BARE_SIZE = /(?<!\p{L})(?:magnums?|j[eé]roboams?|rehoboams?|m[ae]thusalems?|methuselahs?|salmanazars?|balthazars?|nebuchadnezzars?|half[ -]bottles?)(?!\p{L})|(?<![\p{L}\d.,])(?:0?[.,](?:187|1875|2|25|375|5|75|750)|1[.,]50?|375|750)(?![\d.,]*\d)/iu;
/** The wine column can come with a description that also says the year, the size or the pack. That is no wine's name. */
function nameOnly(text: string): string {
  return YEAR.test(text) || BARE_SIZE.test(text) || text.search(VOLUME) >= 0 || packNotation(text) || caseWord(text) ? "" : text;
}

export function factsOf(row: DeliveryRow, named: ReadonlyMap<number, NamedColumns>, offered: boolean): MissingWineFacts {
  const substituted = row.disposition === "substitution", columns = substituted ? undefined : named.get(row.sourceRow);
  return { words: row.sourceProduct || row.product, named: columns ? { producer: columns.producer, wine: nameOnly(columns.wine) } : null, row, substituted, offered };
}

function endOf(wine: Identity): string {
  return `${wine.vintageKind === "year" ? String(wine.vintageYear) : wine.vintageKind === "non_vintage" ? "nv" : "unknown"} ${wine.volumeMl} ml`;
}
/** What the lookup compares, at full length. */
const identityOf = (wine: Identity) => `${normalizeIdentityText(`${wine.producer} ${wine.wine}`)} ${endOf(wine)}`.trim();
const lettersOf = (wine: Identity) => [wine.producer, wine.wine].map(nameLetters).join("\n");
const namesOf = (item: LookupCandidateView) => ({ ...item, producer: item.producerName, wine: item.wineName });

/** The letters that the lookup drops. */
const otherScripts = (text: string) => nameLetters(text).replace(/[a-z0-9 ]/g, "");
/** As the lookup compares it, but without year, size and pack. A name wholly in another script stays as it is. */
function plainName(text: string): string { const { name } = readRowText(text); return `${normalizeIdentityText(name) || name} `; }

/**
 * An exact answer becomes a question when the lookup can't tell that it is the right wine: letters it drops differ, or it
 * is about the row's own wine, whatever year, size or pack was typed with it, and the list's columns name another one or
 * another wine came instead. A search for a different wine is taken as it is.
 */
export function askUnlessSure(result: LookupResultView, words: string, row: DeliveryRow | null, draft: DeliveryDraft | null): LookupResultView {
  if (result.kind !== "exact") return result;
  const { candidate } = result, listed = { producer: candidate.producerName, wine: candidate.wineName }, name = `${listed.producer} ${listed.wine}`;
  const own = row !== null && plainName(row.sourceProduct).startsWith(plainName(name)), columns = own ? namedColumns(draft).get(row.sourceRow) : undefined;
  if (otherScripts(words) === otherScripts(name) && !(own && row.disposition === "substitution") && (!columns || sameNames(columns, listed))) return result;
  return { kind: "ambiguous", confirmable: false, reason: "no_exact_identity", candidates: [candidate] };
}

/** Every wine in an answer that the lookup takes for this one. More than one of them can't be received. */
function sameAs(result: LookupResultView, wine: Identity): LookupCandidateView[] {
  if (result.kind === "not_found") return [];
  return (result.kind === "exact" ? [result.candidate] : result.candidates).filter((item) => identityOf(namesOf(item)) === identityOf(wine));
}

/** The names as the search sends them, and whether they had to be shortened to fit. */
function searchNames(wine: Identity) {
  const names = normalizeIdentityText(`${wine.producer} ${wine.wine}`), room = MAX_QUERY - endOf(wine).length - 1;
  return { names: names.slice(0, room), shortened: names.length > room };
}
/** A shortened search only finds wines that start alike. When more of them exist than the answer shows, it settles nothing. */
const undecided = (result: LookupResultView, wine: Identity) => searchNames(wine).shortened && isTruncatedLookup(result);

/**
 * Whether a wine about to be added is on the list already. The list takes another accent or comma for a new wine, but
 * the lookup does not: a second entry would stop both from being received. `alike` is another wine, or another
 * package, that the lookup can't tell from this one. `unchecked` means the answer left out wines that could be it.
 */
export function alreadyListed(result: LookupResultView, wine: Identity): LookupCandidateView | "twice" | "unchecked" | { alike: string } | null {
  if (undecided(result, wine)) return "unchecked";
  const same = sameAs(result, wine), [found] = same;
  if (!found) return null;
  if (same.length > 1) return "twice";
  return found.packageKind === "bottle" && lettersOf(namesOf(found)) === lettersOf(wine) ? found : { alike: `producer ${found.producerName}, wine ${found.wineName}${found.packageKind === "bottle" ? "" : `, as a ${packageWord(found.packageKind, 1)}`}` };
}

/** The search that finds this wine by its full identity, shortened in the names only when it would be too long to send. */
export function queryFor(wine: Identity): string {
  return `${searchNames(wine).names} ${endOf(wine)}`.trim();
}

/** The wine with the approval the server just named, and no other. A wine the catalog has twice can't be received. */
export function pickAdded(result: LookupResultView, wine: ListedWine): LookupCandidateView | "twice" | "unchecked" | null {
  if (result.kind === "not_found") return null;
  if (undecided(result, wine)) return "unchecked";
  const found = (result.kind === "exact" ? [result.candidate] : result.candidates).find((item) => item.approvalId === wine.approvalId && item.packageId === wine.packageId);
  if (result.kind === "ambiguous" && result.reason === "duplicate_identity" || sameAs(result, wine).length > 1) return "twice";
  return found ?? null;
}

/** A note the person can send an owner themselves. Terroir sends nothing. */
export function noteForOwner(facts: MissingWineFacts, venueName: string): string {
  const { row } = facts;
  return [
    facts.substituted ? `A wine came at ${venueName} that may not be on the wine list.` : `This wine ${facts.offered ? "may not be" : "is not"} on the wine list at ${venueName}.`,
    facts.substituted ? `It came instead of: ${facts.words}` : `Wine: ${facts.words}`,
    row ? `Delivery row: ${row.sourceRow}` : null,
    row?.planned ? `Ordered: ${row.planned}` : null,
    row?.sourceRef.trim() ? `Invoice or delivery note: ${row.sourceRef.trim()}` : null,
    "An owner can add it in Terroir under Set up. Then it can be received.",
  ].filter((line) => line !== null).join("\n");
}

import type { PACKAGE_KINDS } from "@/domains/agents/tools/catalog-search";
import { isYear } from "../follow-up/amounts";

export type ReceivingUnit = "bottle" | "case";
export type ReceivingPackageKind = (typeof PACKAGE_KINDS)[number];

export type ReceivingIntentDraft = {
  kind: "receive";
  quantity: number;
  rawQuantity: string;
  unit: ReceivingUnit;
  wineQuery: string;
  vintage?: number | "NV";
  volumeMl?: number;
  packageKind?: ReceivingPackageKind;
  /** The container an answer named. It is held against the wine that is picked; the search stays as it was. */
  container?: ReceivingPackageKind;
  sourceRef?: string;
  /** The number came with no unit, so it may be part of the wine's name or its size: "19 Crimes". */
  bareNumber?: true;
  rawQuery: string;
};

const RECEIVE_PATTERN = /^\s*(?:(?:please|can\s+you|could\s+you|let'?s|(?:i|we)(?:['’]ve|\s+have)?)\s+)?(?:(?:just|only)\s+)?(?:receive[ds]?|receiving|log\s+(?:a\s+)?(?:receipt|delivery)\s+of)\s+(-?\d+(?:\.\d+)?)(?![\d.])\s*(?:(bottles?|btls?|cases?|cs|packages?|pkgs?|cans?|kegs?|bag[\s_-]*in[\s_-]*box(?:es)?)\b)?\s*(?:of\s+)?(.+?)\s*$/i;
const SOURCE_REF_PATTERN = /\b(?:ref|reference|invoice|inv|delivery|purchase\s+order|po)\b(?:\s*[:#]\s*|\s+)([a-z0-9][a-z0-9._/-]{0,63})\b/i;
/** "Special Delivery 2020" and "Special Delivery Red" are wines: after "delivery" only a code with a digit that is no year is a reference. */
const NAMED_DELIVERY = /\bdelivery\s+(?:(?:1[89]|2[01])\d{2}\b|(?![a-z0-9._/-]*\d))/i;
/** "75 cl", "750ml", "1.5 L". The L of "6 L'Ancien" is no litre. */
const SIZE = "(\\d+(?:\\.\\d+)?)\\s*(ml|millilit(?:er|re)s?|cl|centilit(?:er|re)s?|l|lit(?:er|re)s?)\\b(?!['’])";
const SIZE_PATTERN = new RegExp(`(?<![\\d.])${SIZE}`, "i");
const STARTS_WITH_SIZE = new RegExp(`^${SIZE}`, "i");
const LEADING_UNIT = /^(bottles?|btls?|cases?|cs|cans?|kegs?|bag[\s_-]*in[\s_-]*box(?:es)?)\b\s*(?:of\s+)?(?=\S)/i;
const MAGNUM_PATTERN = /\bmagnums?\b/i;
const VINTAGE_YEAR_PATTERN = /\b(1[89]\d{2}|2[01]\d{2}|2200)\b/;
const NV_PATTERN = /\bNV\b/i;

export function parseUnitToken(rawUnit: string | undefined): { unit: ReceivingUnit; packageKind?: ReceivingPackageKind } {
  const token = rawUnit?.toLowerCase().replace(/[\s-]+/g, "_");
  if (!token) return { unit: "bottle" };
  if (token === "case" || token === "cases" || token === "cs") return { unit: "case" };
  if (token.startsWith("bottle") || token.startsWith("btl")) return { unit: "bottle", packageKind: "bottle" };
  if (token.startsWith("can")) return { unit: "bottle", packageKind: "can" };
  if (token.startsWith("keg")) return { unit: "bottle", packageKind: "keg" };
  return token.startsWith("bag") ? { unit: "bottle", packageKind: "bag_in_box" } : { unit: "bottle" };
}

function stripMatch(text: string, match: RegExpExecArray): string {
  return `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.trim();
}

export type WineDetails = Pick<ReceivingIntentDraft, "wineQuery" | "vintage" | "volumeMl" | "sourceRef">;

/** Takes the vintage, size and, when a delivery is recorded, its reference out of the words; what is left names the wine. */
export function parseWineDetails(text: string, hasRef = true): WineDetails {
  let rest = text.replace(/[?!.,;]+$/g, "").trim();

  const found = hasRef ? SOURCE_REF_PATTERN.exec(rest) : null;
  const refMatch = found && !NAMED_DELIVERY.test(found[0]) ? found : null;
  const sourceRef = refMatch ? refMatch[1].trim() : undefined;
  if (refMatch) rest = stripMatch(rest, refMatch);

  let volumeMl: number | undefined;
  const sizeMatch = SIZE_PATTERN.exec(rest);
  if (sizeMatch) {
    const unit = sizeMatch[2].toLowerCase();
    volumeMl = Math.round(Number(sizeMatch[1]) * (unit.startsWith("m") ? 1 : unit.startsWith("c") ? 10 : 1000));
    rest = stripMatch(rest, sizeMatch);
  }
  else if (MAGNUM_PATTERN.test(rest)) { volumeMl = 1500; rest = rest.replace(MAGNUM_PATTERN, " ").trim(); }

  let vintage: number | "NV" | undefined;
  const yearMatch = VINTAGE_YEAR_PATTERN.exec(rest);
  if (yearMatch) { vintage = Number(yearMatch[1]); rest = stripMatch(rest, yearMatch); }
  else if (NV_PATTERN.test(rest)) { vintage = "NV"; rest = rest.replace(NV_PATTERN, " ").trim(); }

  const wineQuery = rest.replace(/\s+/g, " ").replace(/^of\s+/i, "").trim();
  return {
    wineQuery,
    ...(vintage !== undefined ? { vintage } : {}),
    ...(volumeMl !== undefined && volumeMl > 0 && volumeMl <= 100_000 ? { volumeMl } : {}),
    ...(sourceRef ? { sourceRef } : {}),
  };
}

/** Pure detector and parser for guided receiving requests (bottles, packages, or cases). */
export function parseReceivingIntent(raw: string): ReceivingIntentDraft | null {
  const trimmed = raw.trim();
  const match = RECEIVE_PATTERN.exec(trimmed);
  if (!match) return null;

  const said = trimmed.slice(match.index + match[0].search(/-?\d/));
  // "Receive 2019 Nebbiolo", "Receive 750 ml bottles of Nebbiolo": a year or a size is never how many arrived.
  if (!match[2] && (isYear(match[1]) || STARTS_WITH_SIZE.test(said))) return withoutAmount(trimmed, said);

  const rawQuantity = match[1];
  const { unit, packageKind } = parseUnitToken(match[2]);
  // Venue stock is where every delivery goes, so saying it asks for nothing else.
  const details = parseWineDetails(match[3].replace(/\s+(?:in|into|to)\s+(?:the\s+)?venue\s+stock\b/i, ""));
  if (!details.wineQuery) return null;

  return {
    kind: "receive", quantity: Number(rawQuantity), rawQuantity, unit, rawQuery: trimmed, ...details,
    ...(packageKind ? { packageKind } : {}), ...(match[2] ? {} : { bareNumber: true as const }),
  };
}

/** A delivery with no amount in it. Zero is no amount, so the amount is asked for, and the vintage and size stay. */
function withoutAmount(rawQuery: string, said: string): ReceivingIntentDraft | null {
  const { wineQuery: words, ...details } = parseWineDetails(said);
  const leading = LEADING_UNIT.exec(words);
  const wineQuery = leading ? words.slice(leading[0].length) : words;
  if (!wineQuery) return null;
  const { unit, packageKind } = parseUnitToken(leading?.[1]);
  return { kind: "receive", quantity: 0, rawQuantity: "", unit, rawQuery, wineQuery, ...details, ...(packageKind ? { packageKind } : {}) };
}

/** Words that say where bottles go. "At $12" and "in 2 cases" do not. */
const PLACE = /(?:^|\s)((?:in(?:to)?|to|at|on(?:to)?)\s+(?!\d)(?:(?:the|our|my)\s+)?\p{L}.*?)(?=\s+of\s|$)/iu;

/** The place a delivery was said to go to, when no wine on the list has those words in its name: "in the cellar". */
export function placeSaid(wineQuery: string, isName: (words: string) => boolean): string | undefined {
  const words = PLACE.exec(wineQuery)?.[1].replace(/[\s,;.]+$/, "");
  return words === undefined || isName(words) ? undefined : words;
}

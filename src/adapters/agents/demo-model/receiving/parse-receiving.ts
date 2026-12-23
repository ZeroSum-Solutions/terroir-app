import type { PACKAGE_KINDS } from "@/domains/agents/tools/catalog-search";
import { isYear } from "../follow-up/amounts";
import { withoutVenueStock } from "./place";
import { REFERENCE_UNCLEAR, takeReference } from "./reference";
import { AMOUNT_NOTE, saysSeveral, ungroupNumbers, unusableAmount } from "./said-amount";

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
  /** The number the first message opened with, with no unit. Once another amount is given, it can only be part of the name or size. */
  leadNumber?: string;
  /** A size no package has, as it was said: "150 L". No wine fits it. */
  oddSize?: string;
  /** Why nothing can be prepared from these words. It is said instead, and the request ends. */
  refusal?: string;
  /** More than one amount was said. Only a wine whose name holds all of it makes it one delivery. */
  several?: true;
  /** Said with the next question about the amount: why the last one wasn't used. */
  note?: string;
  rawQuery: string;
};

const VERB = "^\\s*(?:(?:please|can\\s+you|could\\s+you|let'?s|(?:i|we)(?:['’]ve|\\s+have)?)\\s+)?(?:(?:just|only)\\s+)?(?:receive[ds]?|receiving|log\\s+(?:a\\s+)?(?:receipt|delivery)\\s+of)\\s*[:,]?\\s+";
const OPENS = new RegExp(`${VERB}(?=-?\\d|(?:about\\s+|half\\s+)?(?:an?|one|two|three|four|five|six|several|few)\\s+dozen|between\\s+\\d)`, "i");
/** "2,000" is written as an amount, and never as a year. */
const GROUPED = new RegExp(`${VERB}\\d{1,3},\\d{3}(?!\\d)`, "i");
const AMOUNT = /^(-?\d+(?:\.\d+)?)(?![\d.])\s*(?:[x×](?:\s+(?=\p{L})|\s*(?=\d)))?(?:(bottles?|btls?|cases?|cs|packages?|pkgs?|cans?|kegs?|bag[\s_-]*in[\s_-]*box(?:es)?)\b)?\s*(?:of\s+)?(.+?)\s*$/iu;
/** "75 cl", "750ml", "1.5 L". The L of "6 L'Ancien", "6 L. Jadot" and "6 L-Shaped" is no litre. */
const SIZE = "(\\d+(?:\\.\\d+)?)\\s*(ml|millilit(?:er|re)s?|cl|centilit(?:er|re)s?|l(?![-‐]|\\.\\s*\\p{L})|lit(?:er|re)s?)\\b(?!['’])";
const SIZE_PATTERN = new RegExp(`(?<![\\d.])${SIZE}`, "iu");
const STARTS_WITH_SIZE = new RegExp(`^${SIZE}`, "iu");
const MAX_VOLUME_ML = 100_000;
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

const millilitres = (value: string, unit: string) => Math.round(Number(value) * (/^m/i.test(unit) ? 1 : /^c/i.test(unit) ? 10 : 1000));

/** The size words written one way: "750ml", "75 cl" and "a magnum" are "750 ml" and "1500 ml", as a wine's label has them. */
export const sizeInWords = (text: string) => text.replace(new RegExp(SIZE_PATTERN, "giu"), (_, value: string, unit: string) => ` ${millilitres(value, unit)} ml `)
  .replace(/\bmagnums?\b/gi, " 1500 ml ");

export type WineDetails = Pick<ReceivingIntentDraft, "wineQuery" | "vintage" | "volumeMl" | "oddSize" | "packageKind">;

const IN_CONTAINER = /\s+in\s+(?:(?:an?|the)\s+)?(bottles?|btls?|cans?|kegs?|bag[\s_-]*in[\s_-]*box(?:es)?)$/i;
/** Takes the vintage, the size and "in bottles" out of the words; what is left names the wine. */
export function parseWineDetails(text: string): WineDetails {
  let rest = text.replace(/[?!.,;]+$/g, "").replace(/^[\s,;:–—-]+(?=[\p{L}\p{N}])/u, "").trim();
  let volumeMl: number | undefined, oddSize: string | undefined;
  const sizeMatch = SIZE_PATTERN.exec(rest);
  if (sizeMatch) {
    const said = millilitres(sizeMatch[1], sizeMatch[2]);
    if (said > 0 && said <= MAX_VOLUME_ML) volumeMl = said; else oddSize = sizeMatch[0].trim();
    rest = stripMatch(rest, sizeMatch);
  }
  else if (MAGNUM_PATTERN.test(rest)) { volumeMl = 1500; rest = rest.replace(MAGNUM_PATTERN, " ").trim(); }

  let vintage: number | "NV" | undefined;
  const yearMatch = VINTAGE_YEAR_PATTERN.exec(rest);
  if (yearMatch) { vintage = Number(yearMatch[1]); rest = stripMatch(rest, yearMatch); }
  else if (NV_PATTERN.test(rest)) { vintage = "NV"; rest = rest.replace(NV_PATTERN, " ").trim(); }

  // "Nebbiolo in 750 ml bottles" leaves "in bottles" once the size is out. That names the container, and no part of the wine.
  const held = IN_CONTAINER.exec(rest);
  if (held) rest = rest.slice(0, held.index);
  else if (volumeMl !== undefined || oddSize !== undefined) rest = rest.replace(/\s+in(?:\s+(?:a|the))?$/i, "");
  const packageKind = parseUnitToken(held?.[1]).packageKind;
  const wineQuery = rest.replace(/\s+/g, " ").replace(/^of\s+/i, "").trim();
  return {
    wineQuery,
    ...(vintage !== undefined ? { vintage } : {}),
    ...(volumeMl !== undefined ? { volumeMl } : {}),
    ...(oddSize !== undefined ? { oddSize } : {}),
    ...(packageKind !== undefined ? { packageKind } : {}),
  };
}

const TWO_CONTAINERS = "That names two kinds of container, so no delivery was prepared. Say it again with the one that arrived, such as “Receive 6 bottles of Nebbiolo”.";

/** Says how the bottles or the day were, and nothing about which wine: "in good condition", "today". */
const SAYS_NOTHING = /[\s,]+(?:in\s+(?:good|great|perfect|fine)\s+(?:condition|shape|order)|(?:just\s+now|today|this\s+(?:morning|afternoon|evening)))[\s.!]*$/i;

/** Pure detector and parser for guided receiving requests (bottles, packages, or cases). */
export function parseReceivingIntent(raw: string): ReceivingIntentDraft | null {
  const rawQuery = raw.trim();
  const { text, ref, unclear } = takeReference(ungroupNumbers(rawQuery));
  const sourceRef = ref === undefined ? {} : { sourceRef: ref };
  const opening = OPENS.exec(text);
  if (!opening) return null;
  const said = withoutVenueStock(text.slice(opening[0].length)).replace(SAYS_NOTHING, "");
  const several = saysSeveral(said) ? { several: true as const } : {};
  if (unclear) return { kind: "receive", quantity: 0, rawQuantity: "", unit: "bottle", wineQuery: "", rawQuery, refusal: REFERENCE_UNCLEAR };
  const unusable = unusableAmount(said);
  if (unusable !== undefined) { const asked = withoutAmount(rawQuery, said.slice(unusable.length)); return asked && { ...asked, ...sourceRef, note: AMOUNT_NOTE, ...several }; }

  const match = AMOUNT.exec(said);
  if (!match) return null;
  // "Receive 2019 Nebbiolo", "Receive 750 ml bottles of Nebbiolo": a year or a size is never how many arrived.
  if (!match[2] && ((isYear(match[1]) && !GROUPED.test(rawQuery)) || STARTS_WITH_SIZE.test(said))) { const asked = withoutAmount(rawQuery, said); return asked && { ...asked, ...sourceRef, ...several }; }

  const rawQuantity = match[1];
  const { unit, packageKind } = parseUnitToken(match[2]);
  const details = parseWineDetails(match[3]);
  if (!details.wineQuery) return null;

  return {
    kind: "receive", quantity: Number(rawQuantity), rawQuantity, unit, rawQuery, ...details, ...sourceRef,
    ...several,
    ...(packageKind && details.packageKind && packageKind !== details.packageKind ? { refusal: TWO_CONTAINERS } : {}),
    ...(packageKind ? { packageKind } : {}), ...(match[2] ? {} : { bareNumber: true as const, leadNumber: rawQuantity }),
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

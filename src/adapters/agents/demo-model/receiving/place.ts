import { foldWords, holdsPhrase } from "../follow-up/options";
import { fitsWhole } from "./same-name";

const NOUN = "(?:aisle|back|bar|basement|bay|bin|cabinet|cave|cellar|column|cooler|counter|display|floor|fridge|garage|kitchen|level|lounge|office|pantry|patio|rack|restaurant|room|row|section|shelf|shelves|stand|station|stockroom|storage|store|storeroom|terrace|vault|walk[-\\s]?in|warehouse|zone)s?";
const PLACED = new RegExp(`(?:^|[\\s,;(–-])((?:in|into|inside|to|at|on|onto|for|by)\\s+(?:[\\p{L}\\p{N}'’.-]+\\s+){0,4}?(${NOUN})\\b([^,;()]*?))(?=\\s+of\\s|\\s*[,;()]|[\\s.!]*$)`, "giu");
/** "…, cellar" and "(back bar)": a place on its own at the end. */
const TRAILING = new RegExp(`[,;(–-]\\s*((?:the\\s+|our\\s+)?(?:[\\p{L}\\p{N}]+\\s+)?(${NOUN})(?:\\s+(?:\\d+|[a-z]))?)\\s*\\)?[\\s.!]*$`, "iu");
/** "…upstairs": a place that needs no word before it. */
const FLOOR = /(?:^|[\s,;(–-])((?:(?:to|in|at|for)\s+)?(?:the\s+)?(?:upstairs|downstairs))\)?[\s.!]*$/i;
const VENUE_STOCK = /[\s,]*\b(?:in|into|to|at|for)\s+(?:(?:the|our)\s+)?venue\s+stock\b(?!\s*room)/gi;

/** Venue stock is where every delivery goes, so saying it asks for nothing else. */
export const withoutVenueStock = (text: string) => text.replace(VENUE_STOCK, " ").trim();

/**
 * The place a delivery was said to go to: "in the cellar", "for the bar". Read
 * before any wine is matched, so "bar" can't find a Barolo. A phrase is a
 * wine's only where a name holds it whole ("Red at the Bar") or goes on from
 * the place word ("in Cellar Reserve").
 */
export function placeIn(text: string, names: readonly (readonly string[])[]): string | undefined {
  const inName = (words: string) => { const phrase = foldWords(words); return phrase.length > 0 && names.some((name) => holdsPhrase(name, phrase)); };
  for (const [, phrase, noun, tail] of text.matchAll(PLACED)) {
    const head = phrase.slice(0, phrase.length - tail.length), next = foldWords(tail)[0];
    if (inName(head) || (next !== undefined && inName(`${noun} ${next}`))) continue;
    return phrase.trim().replace(/[\s.!]+$/, "");
  }
  const trailing = TRAILING.exec(text);
  if (trailing && !inName(trailing[2])) return trailing[1].trim();
  const floor = FLOOR.exec(text)?.[1];
  return floor !== undefined && !inName(floor) && !inName(floor.replace(/^.*\s/, "")) ? floor : undefined;
}

const AFTER_WINE = /^(.+?)\s+((in|into|inside|to|at|on|onto|for|near|behind|under)\s+.+)$/i;
/** "Nebbiolo in the humidor": words after a listed wine that say where it went, in a place no list knows. A name that goes on with that word itself is a spelling to settle, not a place. */
export function unreadPlace(query: string, names: readonly string[]): string | undefined {
  const [, wine, place, link] = AFTER_WINE.exec(query) ?? [];
  if (wine === undefined || names.some((name) => fitsWhole(name, query))) return undefined;
  const joint = [...foldWords(wine).slice(-1), ...foldWords(link)];
  return names.some((name) => fitsWhole(name, wine)) && !names.some((name) => holdsPhrase(foldWords(name), joint)) ? place : undefined;
}

const PLACED_HEAD = new RegExp(`\\b(?:in|into|inside|at|on|from|behind)\\s+(?:(?:the|our|my)\\s+)?(?:[\\p{L}\\p{N}]+\\s+)?(${NOUN})\\b(?:\\s+(\\d+|[\\p{L}]+))?`, "giu");
/** The text without "in the cellar", unless a wine is called that: "in Cellar Reserve". */
export const withoutPlaces = (text: string, names: readonly (readonly string[])[]) => text.replace(PLACED_HEAD, (whole, noun: string, next: string | undefined) => {
  const held = (words: string) => names.some((name) => holdsPhrase(name, foldWords(words)));
  if (next === undefined) return " ";
  return held(`${noun} ${next}`) ? whole : ` ${/^\d+$/.test(next) ? "" : next}`;
});

export const placeRefused = (place: string, whole = false) =>
  `Every delivery is recorded in Venue stock when you confirm it, so “${place}” can’t be used here. No delivery was prepared. To record it in Venue stock, say ${whole ? "the whole delivery" : "it"} again without “${place}”.`;

const DAY = /\b((?:on|last)\s+(?:last\s+)?(?:mon|tues|wednes|thurs|fri|satur|sun)day|yesterday|last\s+(?:night|week))\b/i;
/** A day it arrived that isn't now. A delivery is recorded at the time it is confirmed. */
export function otherDay(text: string, names: readonly (readonly string[])[]): string | undefined {
  const day = DAY.exec(text)?.[1];
  return day !== undefined && !names.some((name) => holdsPhrase(name, foldWords(day))) ? day : undefined;
}
export const dayRefused = (day: string) =>
  `A delivery is recorded at the time you confirm it, so “${day}” can’t be used here. No delivery was prepared. To record it now, say it again without “${day}”.`;

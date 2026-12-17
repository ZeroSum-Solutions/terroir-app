import type { Card } from "@/lens/core/cards";
import { cellarLocation, DEMO_YEAR, PLACES } from "@/lens/core/fixtures";
import { MEALS, pickForMeal, PICK_RULE_WHY } from "@/lens/features/collector/pick-rule";
import { drinkSoon, bottleTag, countProgress, findWine, openBottles, openBottlesOf, stockAt, wineLabel } from "@/lens/core/selectors";
import type { DemoState } from "@/lens/core/types";

/** Accent-free, case-free text, curly quotes straightened, single spaced, trailing punctuation dropped. */
const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").replace(/[\u2018\u2019]/g, "'").toLowerCase().replace(/[?!.]+$/, "").replace(/\s+/g, " ").trim();

/** A pour request is a command: it starts with "log" or "pour" (after "please" or "can you"). */
const POLITE = /^(?:(?:please|can you|could you|would you|will you)\s+)+/;
/** A refusal or a question about how to pour is never a request to log one. */
const NOT_A_REQUEST = /\b(?:don'?t|do not|never|how)\b/;
const LOG_POUR = /^log (?:a )?([1-9]\d{0,3}) ?ml pour (?:from|of) (.+)/;
const POUR_ML = /^pour (?:a )?([1-9]\d{0,3}) ?ml (?:(?:of|from) )?(.+)/;
const pourRequest = (text: string) => {
  if (NOT_A_REQUEST.test(text)) return null;
  const command = text.replace(POLITE, "");
  return command.match(LOG_POUR) ?? command.match(POUR_ML);
};
const WHERE = /^where(?:'?s| is| are)? (.+)/;
const WHAT_OPEN = /^(?:what|which)(?:'s| is| are)?\b.*\bopen\b|^open bottles$/;
const WHAT_COUNT = /^(?:what|which)\b.*\bcount/;

const note = (id: string, text: string, at: number): Card[] => [{ id, kind: "note", source: { kind: "stock", at }, text }];
const quoted = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}...` : text);

const PLACE_WORDS = Object.values(PLACES).map((place) => ({ ...place, pattern: new RegExp(`(?:\\b(?:in|at|from) )?(?:the )?\\b${place.label.toLowerCase()}\\b`) }));
/** The place a request names ("in the Cool room", "the Bar Chardonnay"), and the text without it. */
function namedPlace(text: string) {
  const place = PLACE_WORDS.find((row) => row.pattern.test(text));
  return { place, rest: place ? text.replace(place.pattern, " ").trim() : text };
}
const listed = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/**
 * A pour goes to the open bottle in the place the request names. With no place and more than one
 * open bottle of the wine, it asks for a choice: a note and one open-bottle card per bottle.
 */
function pour(state: DemoState, ml: number, text: string, at: number): Card[] {
  const { place, rest } = namedPlace(text);
  const wine = findWine(state, rest);
  if (!wine) return note("ask-pour-unknown", `I don't know a wine called "${quoted(text)}". Try the producer, the name or the vintage.`, at);
  const candidates = openBottlesOf(state, wine.wineId, place?.id);
  if (candidates.length === 0) {
    return note(`ask-pour-none-${wine.wineId}`, `There is no open bottle of ${wineLabel(wine)}${place ? ` in the ${place.label}` : ""}.`, at);
  }
  if (candidates.length > 1 && !place) {
    const places = [...new Set(candidates.map((row) => row.locationLabel))].sort();
    const lead = places.length > 1 ? `${wine.wineName} is open in ${places.length} places: ${listed(places)}. Name the place, or log the pour on one bottle below.`
      : `There are ${candidates.length} open bottles of ${wine.wineName}. Log the pour on one bottle below.`;
    return [...note(`ask-pour-choose-${wine.wineId}`, lead, at),
      ...candidates.map(({ bottle }) => ({ id: `ask-pour-bottle-${bottle.bottleId}`, kind: "open-bottle" as const, source: { kind: "stock" as const, at }, bottleId: bottle.bottleId }))];
  }
  const [{ bottle, locationLabel }] = candidates;
  return [{ id: `ask-pour-${bottle.bottleId}`, kind: "service.record", source: { kind: "suggested", why: `You asked to log a ${ml} ml pour from this bottle (${locationLabel}, ${bottleTag(bottle.bottleId)}).` },
    action: "pour", bottleId: bottle.bottleId, lotId: null, placeId: null, ml, expectedVersion: bottle.stateVersion }];
}

function where(state: DemoState, wineText: string, at: number): Card[] {
  const wine = findWine(state, wineText);
  if (!wine) return note("ask-where-unknown", `I don't know a wine called "${quoted(wineText)}". Try the producer, the name or the vintage.`, at);
  const slot = state.shelves.flatMap((shelf) => shelf.slots).find((row) => row.wineId === wine.wineId);
  return [{ id: `ask-where-${wine.wineId}`, kind: "location", source: { kind: "stock", at }, wineId: wine.wineId, litSlotId: slot?.slotId ?? null }];
}

/** Where a wine is in the collector's cellar: a count and its places, or a note that there is none. */
function whereInCellar(state: DemoState, wineText: string, at: number): Card[] {
  const wine = findWine(state, wineText);
  if (!wine) return note("ask-where-unknown", `I don't know a wine called "${quoted(wineText)}". Try the producer, the name or the vintage.`, at);
  const bottles = state.collector.bottles.filter((bottle) => bottle.wineId === wine.wineId);
  if (bottles.length === 0) return note(`ask-cellar-${wine.wineId}`, `There is no ${wineLabel(wine)} in your cellar.`, at);
  const places = listed(bottles.map(cellarLocation));
  return note(`ask-cellar-${wine.wineId}`, `${wineLabel(wine)}: ${bottles.length} ${bottles.length === 1 ? "bottle" : "bottles"} in your cellar, ${places}.`, at);
}

const VENUE_ONLY = "Pours, open bottles and counts are venue stock. Switch to Service mode for them.";

/** The ask intent table. Plain rules, no model. Null means no rule matched; core then shows the fallback note.
 *  On Collector it answers from the cellar, and venue-only requests come back as unavailable. */
export function matchIntent(state: DemoState, sentence: string, _now: number, mode: "service" | "collector" = "service"): Card[] | null {
  const text = fold(sentence);
  if (!text) return null;
  // Every card reads the stock time Today reads, not the wall clock.
  const at = stockAt(state);
  if (mode === "collector") {
    const whereInCellarMatch = text.match(WHERE);
    if (whereInCellarMatch) return whereInCellar(state, whereInCellarMatch[1].replace(/^(?:the|my|our) /, ""), at);
    if (pourRequest(text) || WHAT_OPEN.test(text) || WHAT_COUNT.test(text)) {
      return [{ id: "ask-venue-only", kind: "unavailable", source: { kind: "rule", why: "Collector mode reads your cellar only." }, reason: VENUE_ONLY }];
    }
    if (/\bdrink soon\b/.test(text)) {
      const soon = drinkSoon(state, DEMO_YEAR);
      if (!soon.length) return note("ask-soon-empty", "No drinking windows close by next year.", at);
      return [{ id: "ask-soon", kind: "drink-soon", source: { kind: "rule", why: "Windows closing by next year." },
        bottleIds: soon.slice(0, 3).map((bottle) => bottle.bottleId) }];
    }
    const mealText = text.split(/\b(?:with|for) (?:a )?/).at(-1);
    const meal = MEALS.find((option) => mealText === option.toLowerCase());
    if (meal || /^(?:what (?:should|can) (?:i|we) drink tonight|tonight's pick)$/.test(text)) {
      const pick = pickForMeal(state, meal ?? null, DEMO_YEAR);
      if (!pick) return note("ask-pick-empty", "No bottles are in their drinking window tonight.", at);
      return [{ id: "ask-pick", kind: "pick", source: { kind: "suggested", why: PICK_RULE_WHY },
        bottleId: pick.bottle.bottleId, alternativeBottleId: pick.alternative?.bottleId ?? null, reason: pick.reason }];
    }
    return null;
  }

  const pourMatch = pourRequest(text);
  if (pourMatch) return pour(state, Number(pourMatch[1]), pourMatch[2].replace(/^(?:the )?(?:open )?/, ""), at);

  const whereMatch = text.match(WHERE);
  if (whereMatch) return where(state, whereMatch[1].replace(/^(?:the|my|our) /, ""), at);

  if (WHAT_OPEN.test(text)) {
    const open = openBottles(state);
    if (open.length === 0) return note("ask-open-none", "No bottles are open.", at);
    return open.map(({ bottle }) => ({ id: `ask-open-${bottle.bottleId}`, kind: "open-bottle" as const, source: { kind: "stock" as const, at }, bottleId: bottle.bottleId }));
  }

  if (WHAT_COUNT.test(text)) {
    const progress = countProgress(state);
    return [{ id: `ask-count-${state.count.countId}`, kind: "count-progress", source: { kind: "stock", at }, placeId: progress.placeId, shelfId: progress.shelfId }];
  }
  return null;
}

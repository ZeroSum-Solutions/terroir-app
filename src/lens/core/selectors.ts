import { summarizeAvailability, type AvailabilityRow } from "@/domains/custody/availability";
import type { LocatedBottle, StockIdentity } from "@/domains/custody/stock-read";
import { summarizeVenueWines, vintageText, type VenueWine } from "@/domains/custody/venue-wines";
import { DEMO_YEAR, PLACES, WINE_LIST } from "./fixtures";
import type { CollectorBottle, DemoState } from "./types";

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const STOP = new Set(["the", "and", "where", "what", "from", "open", "with", "bottle", "wine", "pour", "log", "show", "find", "for", "is", "of", "a", "ml"]);

/** The sample stock read, a fixed local time so the line reads the same in every time zone. */
const SAMPLE_STOCK_READ = () => new Date(2026, 11, 15, 19, 0).getTime();

/**
 * When the stock was last known: the newest change that still stands (an undone one does not count),
 * else the sample stock read at 7:00 pm local. Every "From stock at" line reads this, so Today and Ask agree.
 */
export function stockAt(state: DemoState): number {
  return state.log.findLast((op) => !op.undone)?.at ?? SAMPLE_STOCK_READ();
}

export const placeLabel = (placeId: string) => Object.values(PLACES).find((place) => place.id === placeId)?.label ?? "Unknown place";
export const wineById = (wineId: string): StockIdentity | undefined => WINE_LIST.find((wine) => wine.wineId === wineId);
export const wineLabel = (wine: StockIdentity) => `${wine.producerName} ${wine.wineName} ${vintageText(wine)}`;

/**
 * Null when the records do not agree; callers show that as "Unknown". A 0 ml bottle stays
 * "open" in stock but is empty, so it is left out here and never counts as an open bottle.
 */
export function availability(state: DemoState): AvailabilityRow[] | null {
  const bottles = state.venue.bottles.filter(({ bottle }) => !(bottle.status === "open" && bottle.remainingMl === 0));
  try { return summarizeAvailability({ ...state.venue, bottles }); } catch { return null; }
}
export function venueWines(state: DemoState): VenueWine[] | null {
  const rows = availability(state);
  try { return rows && summarizeVenueWines(rows); } catch { return null; }
}

/** Bottles with wine in them. A 0 ml bottle stays "open" in stock but reads as empty and is left out. */
export function openBottles(state: DemoState): LocatedBottle[] {
  return state.venue.bottles.filter(({ bottle }) => bottle.status === "open" && bottle.remainingMl > 0);
}
/** Open bottles of one wine with wine in them, at one place when a place is given, in stock order. */
export function openBottlesOf(state: DemoState, wineId: string, placeId?: string): LocatedBottle[] {
  return openBottles(state).filter(({ bottle, custodyLocationId }) => bottle.wineId === wineId && (placeId === undefined || custodyLocationId === placeId));
}
/** A short tag that tells two bottles of one wine apart in a label: the last four characters of the id. */
export const bottleTag = (bottleId: string) => `bottle ${bottleId.slice(-4)}`;
export function findBottle(state: DemoState, bottleId: string): LocatedBottle | undefined {
  return state.venue.bottles.find(({ bottle }) => bottle.bottleId === bottleId);
}
export const bottleState = (bottle: LocatedBottle["bottle"]) => bottle.status === "open" && bottle.remainingMl === 0 ? "empty" : bottle.status;

/** Accent-free, case-free match on producer, name and vintage. The best-scoring single wine wins. */
export function findWine(_state: DemoState, text: string): StockIdentity | null {
  const terms = fold(text).split(/[^a-z0-9]+/).filter((term) => term.length > 1 && !STOP.has(term));
  if (terms.length === 0) return null;
  const scored = WINE_LIST.map((wine) => {
    const words = new Set(fold(wineLabel(wine)).split(/[^a-z0-9]+/));
    return { wine, score: terms.filter((term) => words.has(term)).length };
  }).sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  return best.score > 0 && best.score !== next?.score ? best.wine : null;
}

export type WherePlace = { placeId: string; label: string; sealed: number | null; open: number; ml: number };
export type WhereSlot = { slotId: string; shelfId: string; placeId: string; label: string };
export type WhereIs = { wineId: string; places: WherePlace[]; sealed: number | null; open: number; ml: number; slots: WhereSlot[] };

/** Where one wine is. With a place, every figure and slot is for that place only. */
export function whereIs(state: DemoState, wineId: string, placeId?: string): WhereIs | null {
  const rows = availability(state);
  if (!rows || !wineById(wineId)) return null;
  const here = (id: string) => placeId === undefined || id === placeId;
  const places = rows.filter((row) => row.identity.wineId === wineId && here(row.custodyLocationId) && (row.conflicting || row.sealedPackages !== 0 || row.openBottles > 0))
    .map((row) => ({ placeId: row.custodyLocationId, label: row.locationLabel, sealed: row.conflicting ? null : row.sealedPackages, open: row.openBottles, ml: row.remainingOpenMl }));
  const slots = state.shelves.filter((shelf) => here(shelf.placeId)).flatMap((shelf) => shelf.slots.filter((slot) => slot.wineId === wineId)
    .map((slot) => ({ slotId: slot.slotId, shelfId: shelf.shelfId, placeId: shelf.placeId, label: `${placeLabel(shelf.placeId)} · Shelf ${shelf.label} · ${slot.label}` })));
  const sealed = places.reduce<number | null>((sum, place) => sum === null || place.sealed === null ? null : sum + place.sealed, 0);
  return { wineId, places, slots, sealed, open: places.reduce((sum, place) => sum + place.open, 0), ml: places.reduce((sum, place) => sum + place.ml, 0) };
}

export type CountProgress = { placeId: string; shelfId: string; label: string; counted: number; total: number; status: "open" | "saved" };
export function countProgress(state: DemoState): CountProgress {
  const { count } = state;
  const shelf = state.shelves.find((row) => row.shelfId === count.shelfId);
  const slots = shelf?.slots ?? [];
  return { placeId: count.placeId, shelfId: count.shelfId, label: `${placeLabel(count.placeId)} · Shelf ${shelf?.label ?? "?"}`,
    counted: slots.filter((slot) => count.entries[slot.slotId] !== undefined).length, total: slots.length, status: count.status };
}

/** Sealed packages of one wine across every place. Null when unknown; 0 only when known to be none. */
export function sealedPackages(state: DemoState, wineId: string, placeId?: string): number | null {
  if (!wineById(wineId)) return null;
  const rows = availability(state);
  if (!rows) return null;
  const mine = rows.filter((row) => row.identity.wineId === wineId && (placeId === undefined || row.custodyLocationId === placeId));
  return mine.reduce<number | null>((sum, row) => sum === null || row.conflicting || row.sealedPackages === null ? null : sum + row.sealedPackages, 0);
}

/** Collector bottles whose window closes by next year, the most urgent first. */
export function drinkSoon(state: DemoState, year: number): CollectorBottle[] {
  return state.collector.bottles.filter((bottle) => bottle.window.from <= year && bottle.window.to <= year + 1)
    .sort((a, b) => a.window.to - b.window.to || a.bottleId.localeCompare(b.bottleId));
}

const MEAL_STYLES: [RegExp, string[], string][] = [
  [/fish|oyster|seafood|sushi/, ["crisp", "sparkling", "white"], "Crisp wines suit fish and shellfish."],
  [/steak|lamb|beef|roast|grill/, ["bold", "savoury", "red"], "A bold red stands up to grilled meat."],
  [/chicken|pork|mushroom|pasta/, ["light", "rich", "red"], "A lighter red or rich white suits this dish."],
  [/cheese|dessert/, ["sparkling", "rich"], "Bubbles or a rich white suit cheese."],
];
export type Pick = { bottle: CollectorBottle; reason: string; alternative: CollectorBottle | null };

/** Rule-based: style fit to the meal first, then the bottle whose window closes soonest. */
export function pickFor(state: DemoState, meal: string, year: number = DEMO_YEAR): Pick | null {
  const rule = MEAL_STYLES.find(([pattern]) => pattern.test(fold(meal)));
  const styles = rule?.[1] ?? [];
  const ready = state.collector.bottles.filter((bottle) => bottle.window.from <= year && bottle.window.to >= year);
  const ranked = ready.map((bottle) => ({ bottle, fit: bottle.styles.filter((style) => styles.includes(style)).length }))
    .sort((a, b) => b.fit - a.fit || a.bottle.window.to - b.bottle.window.to || a.bottle.bottleId.localeCompare(b.bottle.bottleId));
  const first = ranked[0];
  if (!first) return null;
  const alternative = ranked.find((row) => row.bottle.wineId !== first.bottle.wineId)?.bottle ?? null;
  const reason = `${rule?.[2] ?? "In its drinking window now."} Its window closes in ${first.bottle.window.to}.`;
  return { bottle: first.bottle, reason, alternative };
}

import { GRAPES } from "@/domains/wine-knowledge/grape-names";
import { readGrape } from "@/domains/wine-knowledge/grapes";
import { hasPhrase, plainText } from "@/domains/wine-knowledge/name-match";
import { guidePreferences, PAIRING_GUIDE } from "@/domains/wine-knowledge/pairing-guide";

import type { WineFact } from "../port";
import type { Vintage, WineStyle } from "../naming";
import { GRAPE_NOTES, type GrapeNotes } from "./grapes";
import { REGION_NOTES, type RegionNotes } from "./regions";
import { VINTAGE_NOTES } from "./vintages";

/**
 * What a wine of this kind is usually like, worked out from the facts on its page: its style, its grapes and its region. It is
 * never about the bottle itself, and every screen that shows it says so. What the facts don't settle is left out, not guessed.
 */
export type WineKind = { style: WineStyle | null; country: string | null; region: string | null; grapes: readonly string[] };

export function kindOf(facts: readonly WineFact[]): WineKind {
  const kind: WineKind = { style: null, country: null, region: null, grapes: [] };
  for (const fact of facts) {
    if (fact.field === "style") kind.style = fact.value;
    else if (fact.field === "grapes") kind.grapes = fact.value;
    else kind[fact.field] = fact.value;
  }
  return kind;
}

/* ---------------------------------------------------------------- Grapes */

export type KnownGrape = GrapeNotes & { /** As the page names it. */ name: string; key: string };

/** The grapes of the page that the guide knows, each once, in the page's order. */
export function knownGrapes({ grapes }: WineKind): KnownGrape[] {
  const known = new Map<string, KnownGrape>();
  for (const name of grapes) {
    const { named, clear } = readGrape(name);
    const [only] = named;
    // An entry that names two grapes, or that may hold another, isn't one grape.
    if (!clear || named.length !== 1 || known.has(only.key) || !Object.hasOwn(GRAPE_NOTES, only.key)) continue;
    known.set(only.key, { ...GRAPE_NOTES[only.key], name, key: only.key });
  }
  return [...known.values()];
}
/** Every name that stands for a grape. The notes may use no other key. */
export const GRAPE_KEYS: ReadonlySet<string> = new Set(GRAPES.map(([key]) => key));

/* ---------------------------------------------------------------- Taste */

export const AXES = {
  body: { label: "Body", from: "Light", to: "Full", words: ["Light", "Light to medium", "Medium", "Medium to full", "Full"] },
  tannin: { label: "Tannin", from: "Smooth", to: "Firm", words: ["Very smooth", "Smooth", "Medium", "Quite firm", "Firm"] },
  acidity: { label: "Acidity", from: "Soft", to: "Crisp", words: ["Very soft", "Soft", "Medium", "Quite crisp", "Crisp"] },
  sweetness: { label: "Sweetness", from: "Dry", to: "Sweet", words: ["Dry", "Nearly dry", "Off-dry", "Quite sweet", "Sweet"] },
} as const;
export type Axis = keyof typeof AXES;
export type AxisValue = { axis: Axis; /** 1 to 5, in halves. */ value: number; words: string };
export type Taste = { /** What it was worked out from, in words. */ basis: string; axes: AxisValue[]; flavours: string[]; /** Dry and sweet are both common. */ variesInSweetness: boolean };

const KINDS: Record<WineStyle, string> = {
  red: "red wine", white: "white wine", rose: "rosé", sparkling: "sparkling wine", dessert: "dessert wine", fortified: "fortified wine",
};
/** How these are made decides more than their grapes do, so the grapes are left out of it. */
const BY_STYLE: Partial<Record<WineStyle, { axes: Partial<Record<Axis, number>>; flavours: string[]; variesInSweetness?: true }>> = {
  rose: { axes: { body: 2, acidity: 4, sweetness: 1 }, flavours: ["strawberry", "citrus", "melon"] },
  sparkling: { axes: { body: 2, acidity: 5 }, flavours: ["apple", "citrus", "toast"], variesInSweetness: true },
  dessert: { axes: { body: 4, sweetness: 5 }, flavours: ["honey", "apricot", "candied orange"] },
  fortified: { axes: { body: 5 }, flavours: ["dried fruit", "nuts", "caramel"], variesInSweetness: true },
};

const half = (value: number) => Math.round(value * 2) / 2;
const mean = (values: number[]) => half(values.reduce((total, value) => total + value, 0) / values.length);
const asAxes = (values: Partial<Record<Axis, number>>): AxisValue[] => (Object.keys(AXES) as Axis[]).flatMap((axis) => {
  const value = values[axis];
  return value === undefined ? [] : [{ axis, value, words: AXES[axis].words[Math.round(value) - 1] }];
});
/** The grapes that make a red red, or a white white. A white from red grapes tastes of neither list. */
const fitting = (kind: WineKind) => knownGrapes(kind).filter(({ tannin }) => (tannin !== null) === (kind.style === "red"));

/** Null while the page gives neither a style nor, for a red or a white, a grape that the guide knows. */
export function tasteOf(kind: WineKind): Taste | null {
  if (kind.style === null) return null;
  const made = BY_STYLE[kind.style];
  if (made) return { basis: KINDS[kind.style], axes: asAxes(made.axes), flavours: made.flavours, variesInSweetness: made.variesInSweetness ?? false };
  const grapes = fitting(kind);
  if (grapes.length === 0) return null;
  const variesInSweetness = grapes.some((grape) => grape.variesInSweetness);
  const values: Partial<Record<Axis, number>> = { body: mean(grapes.map(({ body }) => body)), acidity: mean(grapes.map(({ acidity }) => acidity)) };
  if (kind.style === "red") values.tannin = mean(grapes.map(({ tannin }) => tannin ?? 1));
  if (!variesInSweetness) values.sweetness = 1;
  // One of each grape in turn, so that a blend tastes of all of them.
  const flavours = [0, 1, 2].flatMap((place) => grapes.flatMap(({ flavours: all }) => all[place] ?? []));
  return { basis: `${KINDS[kind.style]} from ${listOf(grapes.map(({ name }) => name))}`, axes: asAxes(values), flavours: [...new Set(flavours)].slice(0, 5), variesInSweetness };
}
export function listOf(words: readonly string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/* ---------------------------------------------------------------- Food */

/** The kinds of dish of the pairing guide, as a menu would say them. */
export const DISHES: Record<keyof typeof PAIRING_GUIDE.rules, string> = {
  "Beef": "Beef", "Lamb": "Lamb", "Game Meat": "Game", "Veal": "Veal", "Pork": "Pork", "Poultry": "Chicken and turkey", "Cured Meat": "Cured meats", "Barbecue": "Barbecue",
  "Shellfish": "Shellfish", "Lean Fish": "White fish", "Rich Fish": "Salmon and tuna", "Pasta": "Pasta", "Vegetarian": "Vegetable dishes", "Mushrooms": "Mushrooms",
  "Spicy Food": "Spicy food", "Goat Cheese": "Goat cheese", "Soft Cheese": "Soft cheese", "Hard Cheese": "Hard cheese", "Maturated Cheese": "Aged cheese", "Blue Cheese": "Blue cheese",
  "Sweet Dessert": "Sweet desserts", "Fruit Dessert": "Fruit desserts", "Appetizer": "Starters", "Snack": "Snacks",
};
const PAIRINGS_MAX = 6;
export type Pairings = { /** What these grapes are known for. */ classics: string[]; dishes: string[] };

/**
 * The dishes whose rule this kind of wine meets. A part that the guide can't know, such as the body of a red without grapes,
 * neither meets a rule nor breaks it. Rules that name this style first come first, then those that more of what is known meets.
 */
export function pairingsFor(kind: WineKind): Pairings | null {
  if (kind.style === null) return null;
  const taste = tasteOf(kind), body = taste?.axes.find(({ axis }) => axis === "body")?.value, isSweet = kind.style === "dessert";
  // The guide of the restaurant side has no dessert style: there a dessert wine is a sweet white.
  const style = isSweet ? "white" : kind.style;
  const known = {
    style, body: body === undefined || isSweet ? null : body < 2.5 ? "light" : body < 4 ? "medium" : "full",
    sweetness: isSweet ? "sweet" : taste === null || taste.variesInSweetness ? null : "dry",
  };
  const fits = (Object.keys(DISHES) as (keyof typeof DISHES)[]).flatMap((dish, place) => {
    let met = 0;
    for (const field of ["style", "body", "sweetness"] as const) {
      const wanted = guidePreferences(dish, field), have = known[field];
      if (wanted.length === 0 || have === null) continue;
      if (!wanted.includes(have)) return [];
      met += 1;
    }
    return [{ dish: DISHES[dish], isFirst: guidePreferences(dish, "style")[0] === style, met, place }];
  });
  fits.sort((a, b) => Number(b.isFirst) - Number(a.isFirst) || b.met - a.met || a.place - b.place);
  const grapes = BY_STYLE[kind.style] ? [] : fitting(kind);
  return { classics: [...new Set(grapes.flatMap(({ classics }) => classics))].slice(0, 3), dishes: fits.slice(0, PAIRINGS_MAX).map(({ dish }) => dish) };
}

/** For somebody who starts from the table: a meal, and the style that the pairing guide names first for it. */
export const MEALS: readonly { words: string; style: WineStyle }[] = [
  { words: "Steak", style: "red" }, { words: "Pasta", style: "red" }, { words: "Chicken", style: "white" }, { words: "Fish", style: "white" },
  { words: "Spicy food", style: "white" }, { words: "Starters", style: "sparkling" }, { words: "Hard cheese", style: "red" }, { words: "Dessert", style: "dessert" },
];

/* ---------------------------------------------------------------- Serving */

export type Serving = { celsius: readonly [number, number]; tip: string };
export function servingFor(kind: WineKind): Serving | null {
  if (kind.style === null) return null;
  const body = tasteOf(kind)?.axes.find(({ axis }) => axis === "body")?.value;
  switch (kind.style) {
    case "sparkling": return { celsius: [6, 10], tip: "Chill it for three hours in the fridge. Hold the cork and turn the bottle." };
    case "rose": return { celsius: [8, 12], tip: "Take it out of the fridge about ten minutes before you pour." };
    case "dessert": return { celsius: [8, 12], tip: "Pour small glasses. An open bottle keeps for a week or more in the fridge." };
    case "fortified": return { celsius: [12, 16], tip: "Pour small glasses, a little below room temperature." };
    case "white": return body !== undefined && body >= 4
      ? { celsius: [10, 13], tip: "Too cold hides its scent. Take it out of the fridge about 20 minutes before you pour." }
      : { celsius: [7, 10], tip: "Serve it straight from the fridge. It keeps for two or three days once open." };
    case "red": return body !== undefined && body < 3
      ? { celsius: [13, 15], tip: "Cool it for half an hour in the fridge first." }
      : { celsius: [15, 18], tip: "A warm room is too warm: 15 minutes in the fridge helps. Pour it a while ahead, because air softens firm tannins." };
  }
}
export const inFahrenheit = ([from, to]: Serving["celsius"]) => [from, to].map((degrees) => Math.round(degrees * 9 / 5 + 32)) as [number, number];

/* ---------------------------------------------------------------- Place and year */

/** The region that the page names, by the longest name in it. A country that doesn't fit rules it out: La Rioja is in Argentina too. */
export function regionOf({ region, country }: WineKind): { key: string; notes: RegionNotes } | null {
  if (region === null) return null;
  const words = plainText(region).split(" "), land = country === null ? null : plainText(country);
  let best: { key: string; notes: RegionNotes; length: number } | null = null;
  for (const [key, notes] of Object.entries(REGION_NOTES)) {
    if (land !== null && !notes.countries.includes(land)) continue;
    for (const name of notes.names) if (name.length > (best?.length ?? 0) && hasPhrase(words, name)) best = { key, notes, length: name.length };
  }
  return best && { key: best.key, notes: best.notes };
}

/** What a vintage says: how old the wine is, and the weather of that year where the guide has a note about the region. */
export function vintageStory(kind: WineKind, vintage: Vintage, thisYear: number): { age: string; weather: string | null } {
  if (vintage === "non_vintage") return { age: "A blend without one year on the label, made to taste much the same each time.", weather: null };
  const years = thisYear - vintage, place = regionOf(kind);
  const age = years <= 0 ? `From the ${vintage} harvest, so it is very young.` : `From the ${vintage} harvest, about ${years === 1 ? "one year" : `${years} years`} ago.`;
  return { age, weather: place ? VINTAGE_NOTES[place.key]?.[vintage] ?? null : null };
}

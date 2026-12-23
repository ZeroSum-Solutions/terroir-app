import { BODY_PHRASES, FILLER_WORDS, PAIRING_PHRASES, TYPE_PHRASES, normalize } from "@/lib/wine-intelligence/assistant-lexicon";
import type { FactField, FactValues } from "./pairing-guide";

export type Meaning =
  | { kind: "fact"; field: FactField; values: readonly string[] }
  | { kind: "grape"; grapes: readonly string[] }
  | { kind: "dish"; groups: readonly string[] };
export type Phrase = { words: readonly string[]; meaning: Meaning };

/** The shared lexicon's wine types, as the values a recorded pilot fact can hold. */
const STYLES: Readonly<Record<string, FactValues["style"]>> = {
  "Dessert/Port": "fortified", "Sparkling": "sparkling", "Rosé": "rose", "White": "white", "Red": "red",
};
const BODIES: Readonly<Record<string, FactValues["body"]>> = {
  "Very full-bodied": "full", "Full-bodied": "full", "Medium-bodied": "medium", "Light-bodied": "light", "Very light-bodied": "light",
};
const SWEETNESS: ReadonlyArray<{ values: readonly FactValues["sweetness"][]; phrases: readonly string[] }> = [
  { values: ["off_dry"], phrases: ["off dry", "semi dry", "medium dry", "half dry", "slightly sweet"] },
  { values: ["off_dry", "sweet"], phrases: ["medium sweet", "semi sweet"] },
  { values: ["dry"], phrases: ["dry", "bone dry"] },
  // The lexicon's "Dessert" type is a sweetness here: the pilot records no dessert style.
  { values: ["sweet"], phrases: ["sweet", "sweeter", ...TYPE_PHRASES.filter(t => t.value === "Dessert").flatMap(t => t.phrases)] },
];
const MORE_DISHES: ReadonlyArray<{ groups: readonly string[]; phrases: readonly string[] }> = [
  { groups: ["Beef"], phrases: ["short rib", "short ribs", "brisket", "filet mignon", "meatballs"] },
  { groups: ["Shellfish"], phrases: ["mussels", "clams", "prawn"] },
  { groups: ["Lean Fish"], phrases: ["sea bass", "sushi", "sashimi", "ceviche"] },
  { groups: ["Rich Fish"], phrases: ["trout", "sardines"] },
  { groups: ["Pasta"], phrases: ["pizza"] },
  { groups: ["Vegetarian"], phrases: ["salad"] },
  { groups: ["Barbecue"], phrases: ["ribs"] },
  { groups: ["Spicy Food"], phrases: ["thai", "szechuan", "sichuan"] },
];
/** Names for the same grape sit on one line, so asking for one finds the other. */
const COMMON_GRAPES: ReadonlyArray<readonly string[]> = [
  ["cabernet sauvignon"], ["cabernet franc"], ["merlot"], ["pinot noir"], ["syrah", "shiraz"], ["grenache", "garnacha"],
  ["mourvedre", "monastrell"], ["malbec"], ["zinfandel", "primitivo"], ["tempranillo"], ["sangiovese"], ["nebbiolo"], ["barbera"],
  ["gamay"], ["carmenere"], ["chardonnay"], ["sauvignon blanc"], ["pinot gris", "pinot grigio"], ["pinot blanc", "pinot bianco"],
  ["riesling"], ["chenin blanc"], ["semillon"], ["viognier"], ["gewurztraminer"], ["albarino", "alvarinho"], ["gruner veltliner"],
];

const phrases = (list: readonly string[], meaning: Meaning): Phrase[] => list.map(p => ({ words: normalize(p).split(" "), meaning }));

const FIXED: readonly Phrase[] = [
  ...TYPE_PHRASES.filter(t => STYLES[t.value]).flatMap(t => phrases(t.phrases, { kind: "fact", field: "style", values: [STYLES[t.value]] })),
  ...phrases(["fortified", "sherry", "madeira"], { kind: "fact", field: "style", values: ["fortified"] }),
  ...BODY_PHRASES.flatMap(b => phrases(b.phrases, { kind: "fact", field: "body", values: [BODIES[b.value]] })),
  ...phrases(["full"], { kind: "fact", field: "body", values: ["full"] }),
  ...SWEETNESS.flatMap(s => phrases(s.phrases, { kind: "fact", field: "sweetness", values: s.values })),
  ...PAIRING_PHRASES.flatMap(p => phrases(p.phrases, { kind: "dish", groups: p.values })),
  ...MORE_DISHES.flatMap(d => phrases(d.phrases, { kind: "dish", groups: d.groups })),
  ...COMMON_GRAPES.flatMap(names => phrases(names, { kind: "grape", grapes: names })),
];

/** Longer phrases first, so "white fish" is a dish and "sauvignon blanc" is a grape, not a white wine. */
export function vocabulary(recordedGrapes: ReadonlySet<string>): Phrase[] {
  const recorded = [...recordedGrapes].filter(grape => !COMMON_GRAPES.some(names => names.includes(grape)));
  const parts = new Map<string, string[]>();
  for (const grape of recordedGrapes) for (const word of grape.split(" ")) if (word.length > 2) parts.set(word, [...parts.get(word) ?? [], grape]);
  return [
    ...FIXED,
    ...recorded.map((grape): Phrase => ({ words: grape.split(" "), meaning: { kind: "grape", grapes: [grape] } })),
    // "Cabernet" alone means every recorded grape with that word in it.
    ...[...parts].map(([word, grapes]): Phrase => ({ words: [word], meaning: { kind: "grape", grapes } })),
  ].sort((a, b) => b.words.length - a.words.length);
}

/** Small words around a request that say nothing about the wine. */
const MORE_FILLER = new Set([
  "very", "quite", "really", "bit", "little", "bodied", "body", "style", "grape", "grapes", "food", "foods", "suits", "suit",
  "works", "work", "table", "guest", "guests", "who", "wants", "likes", "this", "these", "one", "maybe", "perhaps", "but",
]);
export const isFiller = (word: string) => FILLER_WORDS.has(word) || MORE_FILLER.has(word);
/** The lexicon's negation check stops at a content word, so words only this file calls filler are swapped for one it knows. */
export const forNegation = (words: readonly string[]) => words.map(word => MORE_FILLER.has(word) ? "the" : word);

import { NEGATION_PHRASES, BODY_PHRASES, FILLER_WORDS, PAIRING_PHRASES, TYPE_PHRASES } from "@/lib/wine-intelligence/assistant-lexicon";
import { FAMILIES } from "./grape-names";
import { SEARCHABLE_GRAPES, grapeVocabulary } from "./grapes";
import { plainText } from "./name-match";
import type { FactField, FactValues } from "./pairing-guide";

export type Meaning =
  | { kind: "fact"; field: FactField; values: readonly string[] }
  /** `part`: one word out of a longer grape name, which may just as well be a word on a label. */
  | { kind: "grape"; grapes: readonly string[]; part?: boolean }
  | { kind: "dish"; groups: readonly string[] }
  | { kind: "cooking" };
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
const RED_MEAT = "red meat";
const MORE_DISHES: ReadonlyArray<{ groups: readonly string[]; phrases: readonly string[] }> = [
  // The lexicon's "red meat" also takes in pork and veal, which suit a white.
  { groups: ["Beef", "Lamb", "Game Meat"], phrases: [RED_MEAT, "red meats"] },
  { groups: ["Beef"], phrases: ["short rib", "short ribs", "brisket", "filet mignon", "meatballs"] },
  { groups: ["Shellfish"], phrases: ["mussels", "clams", "prawn"] },
  { groups: ["Lean Fish"], phrases: ["sea bass", "sushi", "sashimi", "ceviche"] },
  { groups: ["Rich Fish"], phrases: ["trout", "sardines"] },
  { groups: ["Pasta"], phrases: ["pizza"] },
  { groups: ["Vegetarian"], phrases: ["salad"] },
  { groups: ["Barbecue"], phrases: ["ribs"] },
  { groups: ["Spicy Food"], phrases: ["thai", "szechuan", "sichuan"] },
];
/** Food whose name starts with a word that also describes a wine. Read first, so "sweet potato" asks for no sweet wine. */
const FOOD_WITH_A_WINE_WORD: ReadonlyArray<{ groups: readonly string[]; phrases: readonly string[] }> = [
  { groups: ["Lean Fish"], phrases: ["red snapper", "red mullet"] },
  { groups: ["Beef"], phrases: ["dry aged steak", "dry aged beef", "medium steak", "medium burger", "medium ribeye", "medium sirloin"] },
  { groups: ["Lamb"], phrases: ["medium lamb"] },
  { groups: ["Poultry"], phrases: ["white meat"] },
  { groups: ["Veal"], phrases: ["rose veal", "sweetbread", "sweetbreads"] },
  { groups: ["Pasta"], phrases: ["white pizza"] },
  { groups: ["Vegetarian"], phrases: [
    "sweet potato", "sweet potatoes", "sweet corn", "sweetcorn", "sweet pepper", "sweet peppers", "red pepper", "red peppers", "red onion",
    "red cabbage", "red bean", "red lentil", "white bean", "white asparagus", "light salad",
  ] },
  { groups: ["Mushrooms"], phrases: ["white truffle"] },
  { groups: ["Spicy Food"], phrases: ["sweet and sour", "sweet n sour", "sweet chilli", "sweet chili", "red curry", "red thai curry"] },
  { groups: ["Sweet Dessert"], phrases: ["white chocolate", "sweet dessert", "red velvet", "red velvet cake"] },
  { groups: ["Appetizer"], phrases: ["light lunch", "light meal", "light starter", "light bite", "light bites", "light appetizer"] },
  { groups: ["Snack"], phrases: ["light snack"] },
];
/** Cooking and sauce words. They describe the food, and the pairing guide has nothing to say about them. */
const COOKING = [
  "medium rare", "medium well", "medium cooked", "cooked medium", "done medium", "well done", "dry aged", "dry rub", "dry rubbed", "red wine sauce", "white wine sauce",
  "red wine jus", "red wine reduction", "white sauce", "red sauce", "port sauce", "champagne sauce", "rich sauce", "rich gravy", "heavy cream",
  "big meal", "big dinner", "heavy meal", "rich meal",
];

const phrases = (list: readonly string[], meaning: Meaning): Phrase[] => list.map(p => ({ words: plainText(p).split(" "), meaning }));

const FIXED: readonly Phrase[] = [
  ...TYPE_PHRASES.filter(t => STYLES[t.value]).flatMap(t => phrases(t.phrases, { kind: "fact", field: "style", values: [STYLES[t.value]] })),
  ...phrases(["fortified", "sherry", "madeira"], { kind: "fact", field: "style", values: ["fortified"] }),
  ...BODY_PHRASES.flatMap(b => phrases(b.phrases, { kind: "fact", field: "body", values: [BODIES[b.value]] })),
  ...phrases(["full"], { kind: "fact", field: "body", values: ["full"] }),
  ...SWEETNESS.flatMap(s => phrases(s.phrases, { kind: "fact", field: "sweetness", values: s.values })),
  ...PAIRING_PHRASES.flatMap(p => phrases(p.phrases.filter(phrase => phrase !== RED_MEAT), { kind: "dish", groups: p.values })),
  ...FOOD_WITH_A_WINE_WORD.flatMap(d => phrases(d.phrases, { kind: "dish", groups: d.groups })),
  ...phrases(COOKING, { kind: "cooking" }),
  ...MORE_DISHES.flatMap(d => phrases(d.phrases, { kind: "dish", groups: d.groups })),
  ...SEARCHABLE_GRAPES.flatMap(name => phrases([name], { kind: "grape", grapes: [name] })),
];

/** Words with a fixed meaning. A recorded grape can not change it. */
const TAKEN = new Set([...FIXED.filter(p => p.words.length === 1).map(p => p.words[0]), ...NEGATION_PHRASES.flatMap(p => p.split(" "))]);

/**
 * Longer phrases first, so "white fish" is a dish and "sauvignon blanc" is a grape, not a white wine.
 * Grapes recorded in stock add their names, but never a word that already means something else.
 */
export function vocabulary(recordedGrapes: ReadonlySet<string>): Phrase[] {
  const recorded = grapeVocabulary(recordedGrapes, word => TAKEN.has(word) || isFiller(word));
  return [
    ...FIXED,
    ...recorded.names.map((name): Phrase => ({ words: name.split(" "), meaning: { kind: "grape", grapes: [name] } })),
    // "Cabernet" alone means every grape with that word in its name.
    ...[...FAMILIES.flat().filter(name => !name.includes(" ")), ...recorded.parts].map((word): Phrase => ({ words: [word], meaning: { kind: "grape", grapes: [word], part: true } })),
  ].sort((a, b) => b.words.length - a.words.length);
}

/** Every meaning a mistyped word may have been aimed at. */
export const knownWords = (): string[] => [...TAKEN].filter(word => word.length >= 5);

/** Small words around a request that say nothing about the wine. */
const MORE_FILLER = new Set([
  "very", "quite", "really", "bit", "little", "bodied", "body", "style", "grape", "grapes", "food", "foods", "suits", "suit",
  "works", "work", "table", "guest", "guests", "who", "wants", "likes", "this", "these", "one", "maybe", "perhaps", "but",
  "are", "was", "were", "she", "he", "they", "her", "his", "their", "thanks", "thank", "drinks", "enjoys", "enjoy", "prefers", "prefer",
]);
export const isFiller = (word: string) => FILLER_WORDS.has(word) || MORE_FILLER.has(word);

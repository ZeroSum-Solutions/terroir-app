import { FAMILIES, GRAPES } from "@/domains/wine-knowledge/grape-names";

/**
 * The words a stock question may be made of. This is a list of what is
 * allowed, so a word that is missing here costs a refusal, never a pass. No
 * word about a person, a body, food, drinking or what is in a wine belongs in it.
 */

const words = (text: string) => text.trim().split(/\s+/);

/** Say nothing about which wine: "any more of the". */
export const FILLER = new Set(words("a an the any some our of all more other else every both total just only exactly about recent recently latest last next new current enough whole different many much kind kinds type types sort sorts"));
const NUMBER_WORDS = new Set(words("one two three four five six seven eight nine ten eleven twelve dozen half couple "));
/** What a wine comes in, and the plain words for wine. */
export const CONTAINERS = new Set(words("bottle bottles btl btls case cases package packages magnum magnums keg kegs cans box boxes wine wines lot lots item items stock inventory"));
/** Work itself, asked about by name. */
const WORK = words("delivery deliveries shipment shipments order orders receipt receipts invoice invoices count counts variance everything anything levels level tally");
const SAID_OF_A_WINE = [...words("red reds white whites rose roses rosado rosato sparkling sparklings bubbles fizz still dry sweet dessert fortified orange full medium light bodied vintage vintages nv open opened sealed unopened full empty"),
  "non vintage", "off dry", "by the glass", "that one", "this one", "these ones",
  ...words("reserve reserva riserva brut cuvee champagne prosecco cava cremant barolo barbaresco chianti bordeaux burgundy bourgogne beaujolais rioja sancerre chablis port sherry madeira amarone valpolicella brunello rhone napa sonoma mosel tuscany piedmont loire alsace douro"),
  ...words("french italian spanish german portuguese austrian australian american californian argentinian chilean greek")];
/** What is open on the page. "It" and "them" point at something said, so they are read as a follow-up. */
const ON_THE_PAGE = words("this these selected");
export const POINTS_BACK = /\b(?:it|its|them|they|those|that|ones|one|same)\b/;

const PHRASES = new Set([...CONTAINERS, ...WORK, ...SAID_OF_A_WINE, ...ON_THE_PAGE, ...words("it them they those ones that same"), ...[...GRAPES, ...FAMILIES].flat()]);
// Also a bed, and a cheese.
for (const word of ["cot", "pecorino"]) PHRASES.delete(word);
const LONGEST = 5;
const PLACE_NOUN = "(?:cellar|bar|fridge|cooler|freezer|rack|bin|shelf|room|storage|stockroom|storeroom|store|kitchen|floor|cabinet|warehouse|basement|station|venue|restaurant|building|place|location|delivery|shipment|order|walk in)(?:s|es)?|shelves|deliveries";
/** Only a place noun ends a place, with its number after it. "The bar wine", "5g" and "16s bar" are none. */
const PLACE = new RegExp(`^(?:(?:the|our|this|that|a|any|all|other|last|latest|next|new|current|both|main|back|front|top|bottom|upper|lower|left|right|middle|side|private|dining|tasting|store|bar|kitchen|walk in|upstairs|downstairs) )*(?:wine )?(?:(?:${PLACE_NOUN}) )*(?:${PLACE_NOUN})(?: (?:\\d{1,4}[a-z]?|[a-z]\\d{0,3}))?$|^(?:upstairs|downstairs)$`);
const NAMES_A_PLACE = new RegExp(`(?:^| )(?:${PLACE_NOUN})(?: |$)`);
/** Whether a recorded label says it is a place: "Riesling rack" does, a bin labelled "House Red" doesn't. */
export const saysPlace = (label: string) => NAMES_A_PLACE.test(label);

/** Never nought: "0.0 wine" is a kind of wine. */
const AMOUNT = /^(?!0+(?:[.,]0+)?(?:ml|cl|l|oz)?$)(?:\d+x?|\d+(?:[.,]\d+)?(?:ml|cl|l|oz)|0[.,]375|0[.,]75|1[.,]5|x|ml|cl|litres?|liters?|oz)$/;
export const isAmount = (word: string) => AMOUNT.test(word) || NUMBER_WORDS.has(word);

/** Whether a phrase says which wine, beyond "two bottles of wine". */
export const saysWhich = (phrase: string) => phrase.split(" ").some((word) => word !== "of" && !FILLER.has(word) && !CONTAINERS.has(word) && !isAmount(word) && !["open", "opened", "sealed"].includes(word));

/** Whether every word is one a wine, an amount or stock work is spoken of with, and at least one says which. */
export function isPlainWine(phrase: string): boolean {
  const said = phrase.split(" ");
  let names = false;
  for (let at = 0; at < said.length;) {
    let taken = 0;
    for (let length = Math.min(LONGEST, said.length - at); length > 0 && taken === 0; length -= 1) {
      const words = said.slice(at, at + length).join(" ");
      if (PHRASES.has(words) || words.length > 4 && words.endsWith("s") && PHRASES.has(words.slice(0, -1))) { taken = length; names = true; }
    }
    if (taken === 0 && isAmount(said[at])) { taken = 1; names = true; }
    if (taken === 0 && FILLER.has(said[at])) taken = 1;
    if (taken === 0) return false;
    at += taken;
  }
  return names;
}

/** "The cellar", "rack 2", "the back bar", "the wine fridge". */
export const isPlainPlace = (phrase: string) => PLACE.test(phrase);

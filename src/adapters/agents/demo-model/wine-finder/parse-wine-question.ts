import { withoutPrices } from "@/adapters/agents/tools/wine-knowledge-port.prices";
import { asksAboutHealthOrDiet, asksWhatIsInAWine, foldSaid, readFood, readOpenOnly } from "@/domains/agents/tools";
import { parseQuery, type Term } from "@/domains/wine-knowledge/parse-query";
import { firmKind } from "@/domains/wine-knowledge/name-match";

/** A question about which wine suits a dish or has a style or grape. `query` is the whole question: the tool accounts for every word of it. */
export type FindWinesIntent = { kind: "find_wines"; query: string };

const LEAD = "^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually|no|sorry)[\\s,]+)*";
const WELL = "(?:(?:really|very|well|nicely|best|great|good|better)\\s+)*";
const GOES_WITH = `(?:go(?:es)?\\s+${WELL}with|(?:pairs?|pairing|match(?:es)?|works?|fits?)\\s+${WELL}(?:with|for)|compl[ei]ments?|accompan(?:y|ies))`;
/** "Goes with", "pairs well with": enough on its own, so a dish the guide doesn't know is still answered as one. */
const PAIRS = new RegExp(`\\b${GOES_WITH}\\b`, "i");
/** "A red for steak", "wine with fish" asks for a pairing too, once a dish is found. */
const WINE_FOR = /\b(?:wines?|reds?|whites?|ros[eé]s?|sparkling|bubbles|something|anything)\s+(?:for|with)\b/i;
/** Asks for food to go with a wine, which nothing recorded can answer. */
const ASKS_FOR_FOOD = /\b(?:what|which)\s+(?:kind\s+of\s+|type\s+of\s+)?(?:foods?|dish(?:es)?|meals?|starters?|mains?|cheeses?)\b/i;
const FOR_DISH = /\b(?:for|with|suits?|having|eating|against|alongside)\b/i;
const ASKS = new RegExp(`${LEAD}(?:what(?:['’]?s)?|which|do\\s+(?:we|you|i)|have\\s+(?:we|you)|any(?:thing)?|some(?:thing)?|is\\s+there|are\\s+there|can|could|how\\s+about|got|give|find|show|list|suggest|recommend|tell\\s+(?:me|us)`
  + "|(?:i|we)(?:['’]?m|['’]?re|\\s+am|\\s+are)?\\s+(?:need|want|looking)|looking\\s+for|need|wines?|pair)\\b", "i");
/** Enough beside a dish only: "a red for steak", "Merlot with steak?". Without one, "a red" may answer a question. */
const ASKS_WITH_DISH = new RegExp(`${LEAD}(?:an?|the|best)\\b|\\?\\s*$`, "i");
/** "Best Syrah" can be a wine's name, so it only asks something as a question. */
const ASKS_FOR_BEST = new RegExp(`${LEAD}(?:the\\s+)?best\\b.*\\?\\s*$`, "i");
/** Asked of one name, "do we have Red Hill?", as much as of a style. */
const ASKS_IF_THERE = new RegExp(`${LEAD}(?:do\\s+(?:we|you|i)|have\\s+(?:we|you)|any|is|are|got|show|list|find)\\b`, "i");
/** Asks what wines are made of, so a grape no list here knows is still looked for. */
const ASKS_GRAPE = /\bwines?\b.*\b(?:contain(?:s|ing)?|made\s+(?:from|of|with))\s+\p{L}/iu;

const CONTAINER = "(?:bottles?|btls?|cases?|packages?|cans?|kegs?|boxes|glasses)";
/** An amount of bottles is about stock, even "how many bottles go with lamb". */
const ASKS_BOTTLES = new RegExp(`\\bhow\\s+much\\b|\\bhow\\s+many\\s+(?:\\p{L}+\\s+)?${CONTAINER}\\b`, "iu");
const ASKS_AMOUNT = new RegExp("\\bhow\\s+many\\b|\\bcount(?:ed|ing|s)?\\b|\\bleft\\b|\\bremain(?:s|ing)?\\b"
  + `|\\b(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|(?:a\\s+)?dozen)\\s+${CONTAINER}\\b`, "i");
/** Money, deliveries, where a wine is and what happened to it are other questions, whatever wine they name. */
const ASKS_OTHER = new RegExp("\\b(?:cost(?:s|ing)?|pric(?:e|es|ed|ing)|paid|margins?|invoices?|receipts?|receiv\\w*|arriv\\w*|deliver\\w*|came\\s+in|sold|moved|happened|history|corked|lose|losing|lost)\\b"
  + "|\\b(?:should|do|can|could|must|to)\\s+(?:we|i)\\s+(?:buy|purchase)\\b|\\bneed\\s+(?:any\\s+)?more\\b|\\b(?:most|least|fewest)\\s+of\\b|\\blow\\s+(?:in|on)\\s+stock\\b"
  + `|\\bgo(?:es)?\\s+for\\b(?!\\s+with\\b)|${LEAD}(?:where|when|who)\\b`, "i");
/** These may be too, but a pairing settles it: "the table ordered lamb, what goes with it?". */
const MAY_ASK_OTHER = new RegExp("\\b(?:(?:re-?)?order(?:s|ed|ing)?|sell(?:s|ers?|ing)?|buy(?:ing)?|purchas(?:e|ing)|worth|value|pay|move|broken?|add|remove|delete|change|rename|write|wrote"
  + "|expensive|cheap(?:er|est)?|popular|missing)\\b|\\blow\\b(?!\\s+(?:in(?!\\s+stock)|tannins?|acid\\w*|alcohol|sugar)\\b)|\\brunning\\s+out\\b", "i");
/** What a guest ordered is what they are eating, not something to buy. */
const GUEST_ORDERED = /\b(?:table(?:\s+\d+)?|guests?|customers?|diners?|they|he|she|someone)\s+(?:(?:has|have|is|are|just)\s+)*order(?:s|ed|ing)\b/gi;
/** These words belong to the stock answer, which knows places and open bottles. A pairing still goes to the wine finder. */
const ASKS_STOCK = /\b(?:stock|inventory|on\s+hand|open(?:ed)?|sealed|unopened|closed|lots?|packages?|bins?|racks?|cellars?|bar|shelf|shelves|fridge|cooler|storage)\b/i;
const ON_PAGE = /\b(?:this|that|these|those|selected|current)\b/i;

/** "In stock" and "right now" say when, not where, and a wine finder only ever looks at what is in stock. */
const NOW = /\b(?:in\s+stock|on\s+hand|right\s+now|at\s+the\s+(?:moment|minute)|currently|here|still)\b/gi;
/** What follows "in" and is not a place: how a wine was made or is sold when that ends the clause, a year, a size, a sauce or how it tastes. */
const NOT_A_PLACE = "(?:(?:an?|the)\\s+)?(?:(?:magnums?|half(?:\\s+bottles?)?|halves|bottles?|oak(?:\\s+(?:barrels?|casks?))?)(?=\\s*(?:$|[?.!,;])|\\s+(?:or|and|for|with|that|which|under|over|from)\\b)"
  + "|(?:1[89]|20)\\d\\d\\b|(?:187|375|500|750|1500)(?=\\s*(?:$|[?.!,;]))|\\d+(?:[.,]\\d+)?\\s*(?:ml|cl|l|lt|litres?|liters?)\\b|(?:general|total|all|style|body)\\b|(?:\\p{L}+\\s+){0,3}(?:sauce|gravy|broth|butter|cream|jus|pastry)\\b)";
/** "In the Wine Room", "at the bar", "in 2B". */
const NAMES_A_PLACE = new RegExp(`(?<!\\b(?:made|aged|comes?|coming|rich|high|low)\\s+)\\b(?:in|at)\\s+(?!${NOT_A_PLACE})[\\p{L}\\p{N}]`, "iu");

/** Words of the question itself. Left in, "which" would be looked for on every label. */
const AROUND: readonly (readonly [RegExp, string])[] = [
  [new RegExp(`${LEAD}(?:(?:can|could)\\s+you\\s+)?(?:tell|show|give)\\s+(?:me|us)\\b`, "i"), " "],
  [new RegExp(`${LEAD}(?:what(?:['’]?s|\\s+is)?|which|how\\s+about)\\b`, "i"), " "],
  [new RegExp(`\\b(?:go(?:es)?|pairs?|pairing|match(?:es)?|works?|fits?)\\s+${WELL}(?=with\\b|for\\b)`, "gi"), " "],
  [/\b(?:compl[ei]ments?|accompan(?:y|ies))\b/gi, " with "],
  [/\b(?:made|comes?|coming)\s+(?:from|of|with|in)\b|\bcontain(?:s|ing)?\b/gi, " "],
  [NOW, " "],
];

/** "Short" is also a way to say bottles are missing, and "short ribs" are not. */
const WE_ARE_SHORT = /\b(?:why|we|i|it|stock)(?:['’](?:re|m|s)|\s+(?:are|am|is|were|was))?(?:\s+we)?\s+(?:\w+\s+)?short\b/i;
/** Whether a wine question is settled before "short", "missing" or "in stock" can make it another one. */
export function speaksFirst(text: string): boolean {
  return asksAboutHealthOrDiet(text) || /\bshort[\s-]?(?:ribs?|loin|crust|pastry)\b/i.test(text) || PAIRS.test(text) && !WE_ARE_SHORT.test(text);
}

const SAYS_WHO = /\b(?:guests?|customers?|diners?|someone|somebody|table|person|people|safe|wines?)\b/i;
const IS_ASKED = /^\s*(?:is|are|does|do|will|would|should|has|have)\b/i;
/** Diet words a wine can be named after: "Kosher Red", "Healthy Vines". */
const IN_A_NAME = "(?:vegan|vegetarian|kosher|halal|keto|health(?:y|ier|iest)?|(?:gluten|sul(?:ph|f)ite|sugar|histamine)[\\s-]+free)";
const NAME_WORDS = new RegExp(`\\b${IN_A_NAME}\\b`, "gi");
/** Stock, amounts, deliveries and what may be received, asked of a wine by its name. */
const OF_THE_WINE = new RegExp(`\\bin\\s+stock\\b|\\bstock\\s+(?:of|for)\\b|\\bon\\s+hand\\b|\\b(?:left|remaining)\\b|\\bshipments?\\b|\\baccept\\b|\\bcatalog(?:ue)?\\b|\\bhow\\s+many\\b.*\\b${CONTAINER}\\b`, "i");
/** "Do we have Healthy Vines?": written as a name. */
const WRITTEN_AS_A_NAME = /^\s*(?:[Dd]o\s+(?:we|you)\s+have|[Hh]ave\s+we\s+got|[Ss]how|[Ff]ind)\b.*\b(?:Vegan|Vegetarian|Kosher|Halal|Keto|Healthy|(?:Gluten|Sul(?:ph|f)ite|Sugar)[\s-]Free)\s+\p{Lu}/u;
/** Asks for a wine that is that way, or whether one is. No stock count can answer it. */
const ASKS_WHETHER = new RegExp(`${LEAD}(?:which|what(?!(?:['’]?s|\\s+is)?\\s+(?:left|in\\s+stock)\\b|\\s+stock\\b)|is(?!\\s+there\\b)|are(?!\\s+there\\b)|suggest|recommend)\\b`
  + `|\\b(?:safe|suit(?:s|ed|able)?|okay|ok|fine)\\b|\\b(?:guests?|customers?|diners?|someone|somebody|person|people)\\b|\\b(?:is|are|be|it['’]?s|that['’]?s)\\s+(?:(?:all|both|certified|fully|really|actually|not|also)\\s+)*${IN_A_NAME}\\b`, "i");

/** A few words that ask nothing: "Butter", "No, the Butter". */
const BARE = /^\s*(?:(?:no|nope)[\s,]+)?(?:(?!(?:in|of|have|has|with|without|which|what|any|is|are|do|does|can|wines?|reds?|whites?|contain\w*|free|traces?)\b)[\p{L}\p{N}'’-]+\s*){1,3}[.!]*\s*$/iu;

/** Someone's health or diet. A wine named after it, counted, stocked or received, is not a question about it. */
function asksHealth(said: string): boolean {
  const text = foldSaid(said);
  if (PAIRS.test(text)) return true;
  // No stock count or delivery answers "traces of nuts in the Syrah". A bare "Butter" may answer which wine was meant.
  if (asksWhatIsInAWine(text)) return !BARE.test(text);
  const asked = /\?\s*$/.test(text) || ASKS.test(text) || IS_ASKED.test(text) || SAYS_WHO.test(text) || WINE_FOR.test(text);
  if (!asked) return false;
  // Whatever is left once the names are gone is about a person: "safe", "allergic", "pregnant".
  if (asksAboutHealthOrDiet(text.replace(NAME_WORDS, " "))) return !ASKS_OTHER.test(text) || ASKS_WHETHER.test(text);
  return !ASKS_OTHER.test(text) && (ASKS_WHETHER.test(text) || !OF_THE_WINE.test(text) && !WRITTEN_AS_A_NAME.test(text));
}

const escaped = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
/** "Oyster Bay" is a label. A dish word written as part of a longer name is not something to eat. */
const isPartOfAName = (text: string, term: Term) => term.kind === "dish" && term.said.every((said) => {
  const found = new RegExp(`\\b${escaped(said)}\\b`, "iu").exec(text);
  return found !== null && /^\p{Lu}/u.test(found[0]) && /^\s+\p{Lu}/u.test(text.slice(found.index + found[0].length));
});

/** Where a message that starts with a count asks something: a new part of it that ends as a question, or a word that asks. */
const ASKED_AFTER = /[.;,!?\n—–](?=[^]*\?)|\b(?:does|do|did|is|are|can|could|which|what|has|have|will|would|should|any)\b/i;
/** The question about health or contents in a message that also holds a count. "I counted 4 bottles of Butter" holds none. */
export function healthBesideCount(said: string): FindWinesIntent | null {
  const at = said.search(ASKED_AFTER), after = at < 0 ? "" : said.slice(at);
  if (asksAboutHealthOrDiet(after) && asksHealth(after)) return asWineQuestion(after);
  return asksAboutHealthOrDiet(said) && asksHealth(said) ? asWineQuestion(said) : null;
}

/** The person's own words. Only a "no" to the last reply goes: it refuses nothing in the question after it. */
const asWineQuestion = (said: string): FindWinesIntent => ({ kind: "find_wines", query: said.replace(/^\s*(?:no|nope)\b(?:\s*[,.]\s*|\s+(?=(?:what|which|show|tell|give|find|do|is|are|can|could|how)\b))/i, "").trim() });

/** What is left when no other request fits, but the words say what a wine is or goes with: "reds without preservatives". */
export function alsoAWineQuestion(said: string): FindWinesIntent | null {
  if (asksWhatIsInAWine(said)) return asWineQuestion(said);
  // "Vegan Red" on its own is a name, and "Oyster Bay" is no dish.
  if (readFood(said) === "name") return null;
  if (ASKS_FOR_FOOD.test(said) || asksAboutHealthOrDiet(said) && !asksAboutHealthOrDiet(foldSaid(said).replace(NAME_WORDS, " "))) return null;
  return parseQuery(readOpenOnly(said).text, new Set(), () => false).terms.some((term) => term.kind !== "name") ? asWineQuestion(said) : null;
}

/**
 * Reads a dish, style or grape question with the words Discover's search
 * knows, so there is one vocabulary. It takes the shape of a question too: a
 * bare "the Syrah" answers something this model asked and is left alone.
 */
export function parseWineQuestion(said: string): FindWinesIntent | null {
  if (asksAboutHealthOrDiet(said)) return asksHealth(said) ? asWineQuestion(said) : null;
  const { openOnly, text: rest } = readOpenOnly(said), text = openOnly ? said : rest;
  if (ASKS_FOR_FOOD.test(text) || ASKS_OTHER.test(text) || ASKS_BOTTLES.test(text)) return null;
  const pairs = PAIRS.test(text), asks = ASKS.test(text) || ASKS_FOR_BEST.test(text);
  if (!pairs && (ASKS_AMOUNT.test(text) || MAY_ASK_OTHER.test(text.replace(GUEST_ORDERED, " ")) || withoutPrices(text).prices.length > 0)) return null;
  const query = AROUND.reduce((left, [pattern, by]) => left.replace(pattern, by), rest)
    .replace(/\s+/g, " ").trim();
  if (query === "") return null;
  const { terms, ignored, unclear } = parseQuery(query, new Set(), () => false);
  const found = asWineQuestion(said);
  const place = text.replace(NOW, " ");
  // An open bottle for a dish is still about the dish. "The bar" is about a place, whatever is open there.
  const dishPlace = rest.replace(NOW, " "), dishForStock = ASKS_STOCK.test(dishPlace) || NAMES_A_PLACE.test(dishPlace);
  const forStock = ASKS_STOCK.test(place) || NAMES_A_PLACE.test(place);
  const dish = terms.some((term) => term.kind === "dish" && (pairs || !isPartOfAName(text, term)));
  if (dish && (pairs || WINE_FOR.test(text) || FOR_DISH.test(text) && !dishForStock) && (asks || WINE_FOR.test(text) || ASKS_WITH_DISH.test(text))) return found;
  if (!asks || ON_PAGE.test(text) && !terms.some((term) => term.kind === "fact")) return null;
  // What goes with a grape or a wine is a dish, and nothing recorded says which.
  if (pairs) return terms.length + ignored.length + unclear.length > 0 && !terms.every((term) => term.kind === "grape") ? found : null;
  if (forStock) return null;
  if (ASKS_GRAPE.test(text) && terms.length > 0) return found;
  // "Do we have Red Hill?" names a wine. A year or a size beside a style does not, and neither does a word that is ruled out.
  const namesAWine = terms.some((term) => term.kind === "name" && !term.ruledOut && firmKind(term.target) === null) && ASKS_IF_THERE.test(text);
  return terms.some((term) => term.kind === "fact" || term.kind === "grape") && !namesAWine ? found : null;
}

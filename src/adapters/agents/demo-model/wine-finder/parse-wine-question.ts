import { parseQuery } from "@/domains/wine-knowledge/parse-query";
import { firmKind } from "@/domains/wine-knowledge/name-match";

/** A question about which wine suits a dish or has a style or grape. `query` is what is asked, without the question around it. */
export type FindWinesIntent = { kind: "find_wines"; query: string };

const LEAD = "^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually|no|sorry)[\\s,]+)*";
/** "Goes with", "pairs well with": enough on its own, so a dish the guide doesn't know is still answered as one. */
const PAIRS = /\b(?:go(?:es)?|pairs?|pairing|match(?:es)?|works?|fits?)\s+(?:(?:really|very|well|nicely|best|great|good|better)\s+)*(?:with|for)\b/i;
/** Asks for food to go with a wine, which nothing recorded can answer. */
const ASKS_FOR_FOOD = /\b(?:what|which)\s+(?:kind\s+of\s+|type\s+of\s+)?(?:foods?|dish(?:es)?|meals?|starters?|mains?|cheeses?)\b/i;
const FOR_DISH = /\b(?:for|with|suits?|having|eating|against|alongside)\b/i;
const ASKS = new RegExp(`${LEAD}(?:what(?:['’]?s)?|which|do\\s+(?:we|you|i)|have\\s+(?:we|you)|any(?:thing)?|some(?:thing)?|is\\s+there|are\\s+there|can|could|how\\s+about|got|give|find|show|list|suggest|recommend`
  + "|(?:i|we)(?:['’]?m|['’]?re|\\s+am|\\s+are)?\\s+(?:need|want|looking)|looking\\s+for|need|wines?|the\\s+best|best|pair)\\b", "i");
/** Enough beside a dish only: "a red for steak", "Merlot with steak?". Without one, "a red" may answer a question. */
const ASKS_WITH_DISH = new RegExp(`${LEAD}(?:an?|the)\\b|\\?\\s*$`, "i");
/** Asked of one name, "do we have Red Hill?", as much as of a style. */
const ASKS_IF_THERE = new RegExp(`${LEAD}(?:do\\s+(?:we|you|i)|have\\s+(?:we|you)|any|is|are|got|show|list|find)\\b`, "i");

/** An amount, a count or what is left is a question about stock, whatever wine it names. */
const ASKS_AMOUNT = /\bhow\s+(?:many|much)\b|\bcount(?:ed|ing|s)?\b|\bleft\b|\bremain(?:s|ing)?\b/i;
/** Money, deliveries, where a wine is and what happened to it are other questions, whatever wine they name. */
const ASKS_OTHER = new RegExp("\\b(?:cost(?:s|ing)?|pric(?:e|es|ed|ing)|paid|margins?|invoices?|receipts?|receiv\\w*|arriv\\w*|deliver\\w*|came\\s+in|sold|moved|happened|history|corked)\\b"
  + `|${LEAD}(?:where|when|who)\\b`, "i");
/** These may be too, but a dish settles it: "the table ordered lamb, what goes with it?". */
const MAY_ASK_OTHER = /\b(?:order(?:s|ed|ing)?|sell(?:s|ing)?|worth|value|pay|move|broken?|add|remove|delete|change|rename|write|wrote)\b/i;
/** These words belong to the stock answer, which knows places and open bottles. A dish still goes to the wine finder. */
const ASKS_STOCK = /\b(?:stock|inventory|on\s+hand|open(?:ed)?|sealed|unopened|closed|bins?|racks?|cellars?|bar|shelf|shelves|fridge)\b/i;
const ON_PAGE = /\b(?:this|that|these|those|selected|current)\b/i;

/** Words of the question itself. Left in, "which" would be looked for on every label. */
const AROUND: readonly (readonly [RegExp, string])[] = [
  [new RegExp(`${LEAD}(?:what(?:['’]?s|\\s+is)?|which|how\\s+about)\\b`, "i"), " "],
  [/\b(?:go(?:es)?|pairs?|pairing|match(?:es)?|works?|fits?)\s+(?:(?:really|very|well|nicely|best|great|good|better)\s+)*(?=with\b|for\b)/gi, " "],
  [/\b(?:made|comes?|coming)\s+(?:from|of|with|in)\b/gi, " "],
  [/\b(?:in\s+stock|on\s+hand|right\s+now|at\s+the\s+moment|currently|here|still|open)\b/gi, " "],
];

/**
 * Reads a dish, style or grape question with the words Discover's search
 * knows, so there is one vocabulary. It takes the shape of a question too: a
 * bare "the Syrah" answers something this model asked and is left alone.
 */
export function parseWineQuestion(text: string): FindWinesIntent | null {
  if (ASKS_FOR_FOOD.test(text) || ASKS_OTHER.test(text)) return null;
  const pairs = PAIRS.test(text), asks = ASKS.test(text);
  if (ASKS_AMOUNT.test(text) && !pairs) return null;
  const query = AROUND.reduce((left, [pattern, by]) => left.replace(pattern, by), text).replace(/\s+/g, " ").trim();
  if (query === "") return null;
  const { terms, ignored, unclear } = parseQuery(query, new Set(), () => false);
  const found = { kind: "find_wines" as const, query };
  if (terms.some((term) => term.kind === "dish") && (pairs || FOR_DISH.test(text)) && (asks || ASKS_WITH_DISH.test(text))) return found;
  if (!asks || MAY_ASK_OTHER.test(text) || ON_PAGE.test(text) && !terms.some((term) => term.kind === "fact")) return null;
  // What goes with a grape or a wine is a dish, and nothing recorded says which.
  if (pairs) return terms.length + ignored.length + unclear.length > 0 && !terms.every((term) => term.kind === "grape") ? found : null;
  if (ASKS_STOCK.test(text)) return null;
  // "Do we have Red Hill?" names a wine. A year or a size beside a style does not.
  const namesAWine = terms.some((term) => term.kind === "name" && firmKind(term.target) === null) && ASKS_IF_THERE.test(text);
  return terms.some((term) => term.kind === "fact" || term.kind === "grape") && !namesAWine ? found : null;
}

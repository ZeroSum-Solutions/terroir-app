import { asksAboutHealthOrDiet, plain } from "./health-question";

/**
 * The check a live model's turn passes before any provider is asked. The stock
 * is not known here, so it cannot tell a wine named Vegan Red from a question
 * about veganism by looking the name up. It fails closed: a person who eats,
 * drinks or drives beside a word about what is in a wine is a health question
 * whatever words follow. A question refused by mistake costs one pointer to
 * the label, and an answer given by mistake could cost a person's health.
 */

const DIET_NAME = "(?:vegan|vegetarian|kosher|halal|keto|paleo|healthy|sober|(?:gluten|sul(?:ph|f)ite|sugar|histamine)[\\s-]+free)";
/** A count of bottles of a wine named after a diet: "How many bottles of Vegan Red are left?" */
const COUNT_OF_A_NAME = new RegExp(`\\b(?:of|called|named|many|much)\\s+(?:the\\s+)?${DIET_NAME}\\s+\\p{L}+`, "giu");
const IS_A_COUNT = /\bhow\s+(?:many|much)\b|\bin\s+stock\b|\bon\s+hand\b|\b(?:left|remaining)\b|\bstock\s+of\b/i;

const PERSON = "(?:i|i['’]m|i['’]ve|i['’]d|i['’]ll|me|my|mine|myself|she|she['’]s|her|hers|he|he['’]s|his|him|they|them|their|guests?|someone|somebody|anyone|friends?|wife|husband|partner|mum|mom|mother|dad|father|sister|brother|daughter|son|customers?|diners?)";
const ACT = "(?:drink\\w*|drank|sips?|sipping|swallow\\w*|glass(?:es)?\\s+of|a\\s+glass|eat\\w*|driv(?:e|ing)|safe(?:ly)?|okay|ok|fine|harm\\w*|risks?|risky|bad\\s+for|good\\s+for|affect\\w*|contain\\w*|tolerate\\w*|taking|medicin\\w*)";
const PERSON_AND_ACT = new RegExp(`\\b${PERSON}\\b[^.?!]*\\b${ACT}\\b|\\b${ACT}\\b[^.?!]*\\b${PERSON}\\b`, "i");

const ALLERGEN = "(?:(?:pea|tree\\s+|wal|hazel)?nuts?|shell\\s?fish|milk|dairy|eggs?|gluten|wheat|soya?|sesame|mustard|celery|lupin|fish|sul(?:ph|f)ites?|sugar|alcohol)";
const INGREDIENT = new RegExp(
  "\\bcontain\\w*|\\bingredients?\\b|\\btraces?\\s+of\\b|\\bmade\\s+(?:with|from)\\b"
  + `|\\bthere\\s+(?:any\\s+|some\\s+)?${ALLERGEN}\\b|\\bdoes\\s+(?!we\\b|you\\b)(?:\\S+\\s+){0,4}?(?:have|has|use|include)\\s+(?:any\\s+|some\\s+)?${ALLERGEN}\\b`
  + "|\\bwhile\\s+(?:\\w+['’]?\\w*\\s+)?taking\\s+(?!stock|delivery|inventory|a\\s+count)", "i");

/** Asks whether something is fine, with no stock, delivery or count it could be about. */
const BUSINESS = /\b(?:stock|inventory|count|counts|delivery|deliveries|shipment|order|invoice|price|receiv\w*|proposal|cellar|bin)\b/i;
const ASKS_IF_OKAY = /^\s*(?:is|are|would|will|could|can|may|should)\b.*\b(?:okay|ok|fine|alright)\s*[?!.]*\s*$/i;

/** A new request for stock: counted, on hand or received. It names no person. */
const NEW_STOCK_REQUEST = /\bhow\s+many\b|\bin\s+stock\b|\bon\s+hand\b|\b(?:left|remaining)\b|\bwhat\s+(?:came|arrived|did\s+we\s+receive)\b|\bdo\s+we\s+(?:have|stock)\b/i;

/** Whether one message is a health question, or could be one, on words alone. */
export function refusesAsHealth(text: string): boolean {
  const said = plain(text);
  const stripped = IS_A_COUNT.test(said) && !PERSON_AND_ACT.test(said) ? said.replace(COUNT_OF_A_NAME, " ") : said;
  return asksAboutHealthOrDiet(stripped) || PERSON_AND_ACT.test(stripped) || INGREDIENT.test(stripped) || ASKS_IF_OKAY.test(stripped) && !BUSINESS.test(stripped);
}

/** Whether a message plainly starts again with stock, naming no person. */
const startsWithStock = (text: string) => NEW_STOCK_REQUEST.test(plain(text)) && !new RegExp(`\\b${PERSON}\\b`, "i").test(plain(text));

export type LiveHealthVerdict = { refuse: boolean; refused: ReadonlySet<string> };

/**
 * Decides one turn by what was said in the whole conversation. Once a person has
 * put a health question, every later message is refused unless it plainly starts
 * with a stock request, because "What about the Merlot?" and "Merlot?" go on with it
 * and name no health word. The refused messages are returned, so they stay out of
 * what a provider is shown for a stock request that follows.
 */
export function liveHealthVerdict(userTexts: readonly string[]): LiveHealthVerdict {
  const current = userTexts.at(-1);
  const earlier = userTexts.slice(0, -1).filter(refusesAsHealth);
  const refused = new Set(earlier);
  if (current === undefined) return { refuse: false, refused };
  const refuse = refusesAsHealth(current) || earlier.length > 0 && !startsWithStock(current);
  return { refuse, refused };
}

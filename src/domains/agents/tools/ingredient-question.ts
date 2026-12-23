/**
 * Whether words ask what is in a wine. Terroir records no ingredients, and the wine search reads
 * a food as a dish: "which wines contain shellfish" would be answered with a wine that suits shellfish.
 * So every food the search knows counts here, beside the foods people are allergic to. A test holds the
 * two together: a dish added to the search and missing here fails it.
 *
 * When it can't be told whether a food is in the wine or on the plate, it is taken to be in the wine.
 * A refusal too many costs an answer. A wine too many can hurt someone.
 */

/** The 14 allergens food law in the EU names, the foods that hold them, and what wine is fined with. */
const ALLERGENS = [
  "gluten|wheat|barley|rye|oat|spelt|kamut|semolina|cereal|grain|malt", "crustacean|shell\\s?fish|sea\\s?food|prawn|shrimp|crab|lobster|crayfish|langoustine|scampi|krill",
  "egg|egg\\s+(?:white|yolk)|albumi?n", "fish|anchov(?:y|ie)|isinglass|gelatine?", "pea\\s?nut|ground\\s?nut", "soya?|soya?\\s?bean|tofu|edamame",
  "milk|dairy|lactose|casein|whey|butter|cream|cheese|yogh?urt", "(?:tree\\s+|wal|hazel|chest|cashew\\s+|brazil\\s+|pine\\s+|macadamia\\s+)?nut|almond|cashew|pecan|pistachio|macadamia",
  "celery|celeriac", "mustard", "sesame|tahini", "sul(?:ph|f)(?:ite|ate|ur)", "lupine?", "mollus[ck]|mussel|oyster|squid|octopus|calamari|cuttlefish|clam|scallop|cockle|whelk|snail|abalone",
  "honey|sugar|blood|meat|animal\\s+product|additive|preservative|allergen",
].join("|");
/** Every other food the wine search reads as a dish. */
const DISHES = [
  "beef|steak|ribeye|sirloin|burger|brisket|filet\\s+mignon|rib|meatball|lamb|mutton|pork|ham|bacon|veal|sweetbread|game|venison|boar|poultry|chicken|turkey|duck",
  "charcuterie|salami|prosciutto|salmon|tuna|mackerel|trout|sardine|cod|sole|halibut|sea\\s+bass|snapper|mullet|sushi|sashimi|ceviche",
  "chevre|roquefort|stilton|gorgonzola|brie|camembert|cheddar|manchego|parmesan|cheese\\s+board|pasta|spaghetti|risotto|lasagna|pizza",
  "vegetarian|vegan|veggie|vegetable|salad|potato|sweet\\s?corn|corn|pepper|onion|cabbage|bean|lentil|asparagus|mushroom|truffle|curry|curries|chill?i|spicy|spicy\\s+food|thai|szechuan|sichuan|sweet\\s+(?:and|n)\\s+sour",
  "dessert|chocolate|cake|velvet|fruit\\s+tart|appetizer|starter|canape|snack|nibble|bite|lunch|light\\s+meal|barbecue|bbq|grill|grilled",
].join("|");
const FOOD = `(?:${ALLERGENS}|${DISHES})(?:e?s)?(?![\\p{L}\\p{N}])`;
/** Small words before a food, and up to two that say which: "any of the", "smoked", "goat". */
const SOME = "(?:(?:any|some|a|an|the|no|added|real|actual|traces?|bits?|kinds?|types?|sorts?|of|much|more|either|both|all)\\s+)*"
  + "(?:(?!(?:for|with|and|or|but|in|at|on|to|that|which|who|if|have|has|had|got|go|goes|pairs?|suits?)\\b)[\\p{L}-]+\\s+){0,2}?";
/** "Fish", "fish or egg", "fish products". */
const FOODS = `${FOOD}(?:\\s+(?:products?|proteins?|oils?|extracts?|powders?|seeds?|derivatives?))?(?:(?:\\s*,\\s*|\\s+)(?:(?:or|and|nor)\\s+)?${SOME}${FOOD})*`;

const re = (source: string, flags = "iu") => new RegExp(source, flags);
/** Says outright that what comes next is in the wine. */
const HOLDS = "\\b(?:contain(?:s|ed|ing)?|includ(?:e|es|ed|ing)|(?:made|produced|processed|fined|clarified|filtered|treated)\\s+(?:up\\s+)?(?:from|of|with|using|out\\s+of)|us(?:e|es|ed|ing)|traces?\\s+of)\\b";
const ANY_FOOD = re(`\\b${FOOD}`);
/** The dish a wine is for: "go with lamb", "for the grilled fish", "suit beef or lamb". It is on the plate, whatever else the sentence says. */
const ON_THE_PLATE = re(`\\b(?:(?:go(?:es)?|going|pairs?|paired|match(?:es)?|works?|fits?)\\s+(?:(?:really|very|well|nicely|best|great|good|better)\\s+)*(?:with|for)|for|suits?|compl[ei]ments?|accompan(?:y|ies))\\s+(?:[\\p{L}-]+\\s+){0,2}?${FOODS}`, "giu");
/** "How much milk does it contain", "fish: which wines contain it". */
const ENDS_ON_HOLDS = /\b(?:contain(?:s|ed|ing)?|includ(?:e|es|ed|ing)|made\s+(?:from|of|with|using)|us(?:e|es|ed|ing))(?:\s+(?:it|them|that|this|those|these|any|some|either))*\s*$/iu;

/** A clause that says something is in the wine, and names a food as that something. */
function saysItHolds(sentence: string): boolean {
  const at = sentence.search(re(HOLDS));
  if (at < 0) return false;
  return ANY_FOOD.test(sentence.slice(at).replace(ON_THE_PLATE, " ")) || ENDS_ON_HOLDS.test(sentence) && ANY_FOOD.test(sentence);
}

/** A sauce, or where bottles or food are kept. "Duck in a cherry sauce" and "any Butter in stock" ask nothing about a wine's ingredients. */
const NOT_THE_WINE = "(?!(?:(?:an?|the|our|my)\\s+)?(?:(?:\\p{L}+\\s+){0,3}(?:sauce|gravy|broth|jus|pastry|oven)\\b|(?:stock|storage|house|cellar|bar|fridge|cooler|kitchen|menu|(?:bin|rack|shelf|room)(?:\\s+\\w+)?)\\s*(?:$|[?.!,;])))";
const INTO = "(?:in|inside|into)";
/** Who eats rather than what is drunk: "the guests have fish", "the menu has oysters". */
const EATS = "(?:we|you|i|they|he|she|who|guests?|customers?|diners?|people|person|someone|somebody|everyone|everybody|friends?|wife|husband|party|group|couple|family|table(?:\\s+\\d+)?|menu|specials?|kitchen|chef|dish(?:es)?|courses?|starters?|mains?|meals?|dinner|lunch|plates?|platter|salad|pasta|bins?|racks?|places?)";
const HELPERS = "(?:(?:also|all|just|only|not|to|will|would|may|might|could|can|should|does|do|is|are|really|actually|ever|already)\\s+)*";

const IN_THE_WINE = [
  // "Fish in it", "with egg in", "which wines is fish in".
  `\\b${FOODS}\\s+${INTO}(?:\\s+(?:it|them|this|that|these|those|here)\\b|\\s*(?:$|[?.!,;]))`,
  // "Is there any fish in the Syrah", "are eggs in any of our wines", "what fish is in this", "does fish go into it".
  `\\b(?:any|is|are|was|were|isn['’]?t|aren['’]?t|there|there['’]?s|does|do|got|have|has|no|traces?|bits?)\\s+(?:there\\s+)?${SOME}${FOODS}\\s+(?:(?:go|goes|get|gets|put|found|present)\\s+)?${INTO}\\s+${NOT_THE_WINE}`,
  `\\b${FOODS}\\s+(?:(?:is|are|was|were|goes|went|gets|ends\\s+up)\\s+)(?:there\\s+)?${INTO}\\s+${NOT_THE_WINE}`,
  // "Fish in Hill Red?", and "any wines with nuts", which can't be told from asking what suits nuts. "A wine with fish" still can.
  `(?:^|[?.!,;:]\\s*)(?:(?:and|so|or|but)\\s+)?${FOODS}\\s+${INTO}\\s+${NOT_THE_WINE}`,
  `\\b(?:any|which|what|are\\s+there|list|show(?:\\s+me)?)\\s+(?:[\\p{L}-]+\\s+){0,3}?(?:wines|reds|whites|ros[eé]s|bottles)\\s+with\\s+${SOME}${FOOD}`,
  `\\bany\\s+(?:[\\p{L}-]+\\s+){0,2}?(?:wine|red|white|bottle)\\s+with\\s+${SOME}${FOOD}`,
  // "Is fish used to make it", "is egg an ingredient".
  `\\b${FOODS}\\s+(?:(?:is|are|was|were|been|being|ever|also)\\s+)*(?:used|added|present|listed|an?\\s+ingredient)\\b`,
  "\\bingredients?\\b",
  `\\b(?:without|with\\s+no|with\\s+added|free\\s+(?:of|from))\\s+${SOME}${FOOD}`,
  // "Do they have nuts", asked of the wines.
  `\\b(?:do|does)\\s+(?:they|it|these|those|this|that)\\s+(?:all\\s+|also\\s+)?have\\s+${SOME}${FOOD}`,
].map((source) => re(source));
/** "Which wines have fish", unless it is the guests who have it. */
const HAS = re(`(\\S+(?:\\s+\\d+)?)\\s+${HELPERS}(?:have|has|having|had|got)\\s+(?:in\\s+(?:it|them)\\s+)?${SOME}${FOOD}`, "giu");
const EATER = re(`^\\W*${EATS}(?:['’]\\p{L}+)?\\W*$`);
/** "Which bins have Oyster Bay": written as a name. */
const NAME_FOLLOWS = /^\s+(?!(?:Or|And|In|OR|AND|IN)\b)\p{Lu}/u;

function saysItHas(text: string): boolean {
  return [...text.matchAll(HAS)].some((said) => {
    const food = said[0].split(/\s+/).at(-1)!, isName = /^\p{Lu}\p{Ll}/u.test(food) && /\b(?:have|has|got)\b/.test(said[0]) && NAME_FOLLOWS.test(text.slice(said.index + said[0].length));
    return !isName && !EATER.test(said[1]);
  });
}

export function asksWhatIsInAWine(said: string): boolean {
  // "Crème", "rosé": the search drops accents before it looks for a dish, so this does too.
  const text = said.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim();
  return text.split(/[?.!]+/).some(saysItHolds) || IN_THE_WINE.some((pattern) => pattern.test(text)) || saysItHas(text);
}

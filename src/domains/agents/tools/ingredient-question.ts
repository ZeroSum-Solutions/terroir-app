/**
 * What a food word in a question is about. Terroir records no ingredients, and the wine search reads a food as a
 * dish: "which wines contain shellfish" would be answered with a wine that suits shellfish. So a food is looked up
 * only when the words plainly put it on the plate or in a wine's name. Everything else is not looked up.
 * A refusal too many costs one more message. A wine too many can hurt someone.
 *
 * Every food the search knows counts here, beside the foods people are allergic to. A test holds the two together.
 */
const FOODS = [
  "gluten|wheat|barley|rye|oat|spelt|kamut|semolina|cereal|grain|malt", "crustacean|shell[\\s-]?fish|sea\\s?food|prawn|shrimp|crab|lobster|crayfish|langoustine|scampi|krill",
  "egg|egg\\s+(?:white|yolk)|albumi?n", "fish|anchov(?:y|ie)|isinglass|gelatine?", "pea\\s?nut|ground\\s?nut", "soya?|soya?\\s?bean|tofu|edamame",
  "milk|dairy|lactose|casein|whey|butter|cream|cheese|yogh?urt", "(?:tree\\s+|wal|hazel|chest|cashew\\s+|brazil\\s+|pine\\s+|macadamia\\s+)?nut|almond|cashew|pecan|pistachio|macadamia",
  "celery|celeriac", "mustard", "sesame|tahini", "sul(?:ph|f)(?:ite|ate|ur)", "lupine?", "mollus[ck]|mussel|oyster|squid|octopus|calamari|cuttlefish|clam|scallop|cockle|whelk|snail|abalone",
  "honey|sugar|blood|meat|animal\\s+product|additive|preservative|allergen",
  "beef|steak|ribeye|sirloin|burger|brisket|filet\\s+mignon|rib|meatball|lamb|mutton|pork|ham|bacon|veal|sweetbread|game|venison|boar|poultry|chicken|turkey|duck",
  "charcuterie|salami|prosciutto|salmon|tuna|mackerel|trout|sardine|cod|sole|halibut|sea\\s+bass|snapper|mullet|sushi|sashimi|ceviche",
  "chevre|roquefort|stilton|gorgonzola|brie|camembert|cheddar|manchego|parmesan|cheese\\s+board|pasta|spaghetti|risotto|lasagna|pizza",
  "veggie|vegetable|salad|potato|sweet\\s?corn|corn|pepper|onion|cabbage|bean|lentil|asparagus|mushroom|truffle|curry|curries|chill?i|spicy|spicy\\s+food|thai|szechuan|sichuan|sweet\\s+(?:and|n)\\s+sour",
  "dessert|chocolate|cake|velvet|fruit\\s+tart|appetizer|starter|canape|snack|nibble|bite|lunch|light\\s+meal|barbecue|bbq|grill|grilled",
].join("|");
const FOOD = `(?:${FOODS})(?:e?s)?(?![\\p{L}\\p{N}])`;
const re = (source: string, flags = "iu") => new RegExp(source, flags);
const ANY_FOOD = re(`\\b${FOOD}`);
/** Kinds of wine, not something to eat. */
const KINDS = /\bdessert\s+(?:wines?|reds?|whites?)\b|\bcream\s+sherr(?:y|ies)\b/giu;
/** "Gluten Free Red": a name. The health check reads the same words on its own. */
const FREE_NAMES = /\b(?:Gluten|Nut|Sugar|Sul(?:ph|f)ite)[\s-]Free(?=\s+\p{Lu})/gu;

const PLACE = "(?:stock|storage|house|cellar|bar|fridge|cooler|kitchen|menu|list|room|bin|rack|shelf|shelves)";
const WINE = "(?:wines?|reds?|whites?|ros[eé]s?|sparkling|bottles?|glass(?:es)?)";
/** "In it", "in our whites". "In a red wine sauce" and "in the wine room" are not. */
const IN_THE_WINE = `in(?:to|side)?\\s+(?:(?:it|them|this|that|these|those)(?=\\s*(?:$|[?.!,;])|\\s+(?:and|or|for|please|at|tonight)\\b)`
  + `|(?:(?:any|some|all|one|each|which|what|of|the|our|your|my|this|that|these|those|an?)\\s+)*(?:(?:red|white|sparkling|dry|sweet|open|house)\\s+)*${WINE}\\b(?!\\s+(?:\\p{L}+\\s+)?(?:sauce|gravy|jus|reduction|${PLACE})\\b))`;
/** One of these anywhere, and a food in the message may be in the wine. */
const INGREDIENT = re("\\b(?:contain\\w*|includ\\w*|ingredients?|made|makes?|making|produc\\w*|process\\w*|fined|fining|clarif\\w*|filter\\w*|treat(?:ed|ment)|us(?:e|es|ed|ing)|traces?|free|without|added|blended\\s+with|mixed|infused|derived|proteins?|content|levels?"
  + `|allerg\\w*|check(?:ed)?|test(?:ed)?|${IN_THE_WINE}|in\\s*(?=$|[?.!,;]))`);
const WHATS_IN = re(`\\bwhat(?:['’]?s|\\s+is|\\s+are|\\s+goes|\\s+went)?\\s+(?:actually\\s+|really\\s+)?${IN_THE_WINE}`);

/** Up to three words that say which: "the grilled", "a 2 year old", "goat's". None may start a new part of the sentence. */
const WHICH = "(?:(?!(?:for|with|and|or|but|in|at|on|to|that|which|who|what|if|have|has|had|having|got|go|goes|is|are|there|no|not|any|some|real|traces?|bits?|little|hints?|touch|do|does|from|of\\s+the|might|may|can|could|would|should|will|must|holds?|avoid\\w*|hat(?:es?|ing))\\b)[\\p{L}\\p{N}'’-]+\\s+){0,4}?";
/** "Fish", "lamb and mushrooms", "salmon, asparagus or potatoes", "duck in a cream sauce", and nothing said to be in a wine by its name. */
const DISH = `${WHICH}${FOOD}(?:\\s+${FOOD})*(?:(?:\\s*,\\s*(?:(?:and|or)\\s+)?|\\s+(?:and|or|&|in|on|with)\\s+)${WHICH}${FOOD}(?:\\s+${FOOD})*)*(?!\\s+in(?:to|side)?\\s+(?:the|our|this|that)\\s+(?!(?:\\p{L}+\\s+)?${PLACE}\\b))`;
const WELL = "(?:(?:really|very|well|nicely|best|great|good|better)\\s+)*";
const PAIRED = re(`\\b(?:with|for|alongside|against|suits?|compl[ei]ments?|accompan(?:y|ies)|(?:go(?:es)?|going|pairs?|paired|pairing|match(?:es)?|works?|fits?)\\s+${WELL}(?:with|for))\\s+${DISH}`, "giu");
/** "Table 4 has oysters, which white": said first, of the people eating, and followed by a question that isn't about what the wines have. */
const SERVED = re("(?:^|[.;!?,]\\s*)(?:(?:and|so|ok|hi|hello)[\\s,]+)?(?:we|i|(?:(?:the|my|our|an?)\\s+)?(?:guests?|customers?|diners?|table(?:\\s+\\d+)?|party|group|couple|family|friends?|wife|husband|chef|kitchen|menu|special))"
  + `(?:['’](?:re|m|ve|s|ll|d))?(?:\\s+(?:is|are|am|has|have|will|would|like|likes|just|going|to|be|having|eating|serving|serves?|order(?:ed|ing)|wants?|cooking|roasting))*\\s+${DISH}(?=\\s*(?:$|[,.;?!](?!\\s*(?:and\\s+|so\\s+)?(?:do|does|is|are|have|has|can|could|might|any\\s+of)\\b))|\\s+(?:tonight|today|tomorrow|now|and|so)\\b)`, "giu");
/** "Any wines with nuts" can't be told from asking what suits nuts. "A wine with fish" still can. */
const WITH_IN = /\b(?:any|which|what|are\s+there|list|show(?:\s+me)?)\s+(?:[\p{L}-]+\s+){0,3}?(?:wines|reds|whites|ros[eé]s|bottles)\s+with\b|\bany\s+(?:[\p{L}-]+\s+){0,2}?(?:wine|red|white|bottle)\s+with\b/iu;

/** The words after the form the answer teaches are a wine's name, as they are after an amount counted or received. */
const REST = "(?:\\s+(?!(?:with|that|which|have|has|in|for|who|are|is|wines?|reds|whites)\\b)[^\\s?!]+){1,8}\\s*[?.!]*\\s*$";
const BY_NAME = re("^\\s*(?:(?:please|can\\s+you)\\s+)?(?:show\\s+(?:me\\s+)?(?:the\\s+)?stock\\s+(?:for|of)|\\p{N}+\\s+(?:bottles?|cases?|cans?|kegs?)\\s+of)" + REST);
const RECORDED = /^\s*(?:(?:i|we)(?:['’]ve)?\s+)?(?:(?:have|just)\s+)*(?:count(?:ed)?|receive[ds]?)\s+[\p{L}\p{N}]+/iu;
/** Only we or a place can have a wine by its name, and it can only be in a place. Anything else may be a wine that has the food. */
const MAY_BE_A_WINE = /\b(?:wines|reds|whites|ros[eé]s)\b/iu;
const HAS = /\b(?:have|has|got)\b/iu, IN = /\s(?:in|into|inside)\s/iu;
const WE_HAVE = re(`\\b(?:we|you|i)\\s+(?:have|got)\\b|\\bhave\\s+(?:we|you|i)\\b|\\b${PLACE}s?(?:\\s+(?:\\p{L}|\\p{N}+\\p{L}?))?\\s+(?:have|has|got)\\b`);
const IN_A_PLACE = re(`\\sin\\s+(?:(?:the|our|my)\\s+)?(?:(?:last|back|wine|main)\\s+)?${PLACE}\\b`);
const ASKED_IN_CAPITALS = /\b(?:which|what|do|does|is|are|can|could|any|has|have)\b/iu;

/** "Oyster Bay", "the Diabetic Duck": each food is written as part of a longer name, in a sentence that isn't written that way. */
function isPartOfAName(text: string): boolean {
  if (MAY_BE_A_WINE.test(text) || HAS.test(text) && !WE_HAVE.test(text) || IN.test(text) && !IN_A_PLACE.test(text)) return false;
  if (!/\s\p{Ll}/u.test(text) && ASKED_IN_CAPITALS.test(text)) return false;
  return [...text.matchAll(re(`\\b${FOOD}`, "giu"))].every((food) => /^\p{Lu}/u.test(food[0])
    && (/^\s+(?!(?:In|Or|And|Free)\b)\p{Lu}/u.test(text.slice(food.index + food[0].length)) || /\S\s+\p{Lu}[\p{L}'’-]*\s+$/u.test(text.slice(0, food.index))));
}

export type FoodQuestion = "none" | "dish" | "name" | "in_the_wine";

/** `in_the_wine` is every question with a food in it that isn't plainly one of the others, and must never be looked up. */
export function readFood(said: string): FoodQuestion {
  // "Crème", "rosé": the search drops accents before it looks for a dish, so this does too.
  const text = said.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().replace(KINDS, "wine").replace(FREE_NAMES, "Red");
  if (WHATS_IN.test(text) || /\bingredients?\b/iu.test(text)) return "in_the_wine";
  if (!ANY_FOOD.test(text)) return "none";
  if (INGREDIENT.test(text)) return "in_the_wine";
  if (BY_NAME.test(text) || RECORDED.test(text)) return "name";
  if (!WITH_IN.test(text) && !ANY_FOOD.test(text.replace(PAIRED, " ").replace(SERVED, " "))) return "dish";
  return isPartOfAName(text) ? "name" : "in_the_wine";
}

/** Whether a food is named at all, on a plate, in a wine or in a wine's name. */
export const namesAFood = (said: string) => ANY_FOOD.test(said);
export const asksWhatIsInAWine = (said: string) => readFood(said) === "in_the_wine";
/** Whether a label holds a food the question names. */
export const namesTheFood = (said: string, label: string) => [...said.matchAll(re(`\\b${FOOD}`, "giu"))].some(([food]) => label.toLowerCase().includes(food.toLowerCase()));

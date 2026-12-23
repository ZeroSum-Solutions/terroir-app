/**
 * Whether words ask what a wine means for someone's health or diet. Terroir
 * records none of that, so such a question is never answered with a wine: a
 * list under "safe for a shellfish allergy" would read as a promise. Both the
 * guided parser and the find_wines tool ask this, because a live model hands
 * the tool the same words a person typed.
 *
 * No list of words is complete, so `leavesHealthOpen` looks again once the
 * search says which words it could not use.
 */

/** Foods people avoid for their health or beliefs. */
const AVOIDED = "(?:(?:pea|tree\\s+|wal|hazel|cashew\\s+)?nuts?|almonds?|cashews?|pistachios?|shell\\s?fish|crustaceans?|molluscs?|mollusks?|shrimps?|prawns?|crabs?|lobsters?|mussels?|oysters?|clams?|squid|sea\\s?food|fish"
  + "|dairy|milk|lactose|cheese|cream|eggs?|gluten|wheat|barley|rye|soya?|sesame|mustard|celery|lupin|meat|pork|beef|animal\\s+products?|alcohol|sugar|additives|preservatives|allergens)";
const CANNOT = "(?:can(?:\\s?no|['’])?t|must\\s?n['’]?o?t|must\\s+not|should\\s?n['’]?t|should\\s+not|(?:not|isn['’]?t|aren['’]?t)\\s+(?:allowed|supposed|able|meant)\\s+to|unable\\s+to)";
const ORGAN = "(?:kidneys?|livers?|hearts?|stomach|gut|bowel|bladder|lungs?|thyroid|skin)";
/** Said of a person, "expecting" is a pregnancy. "We're expecting 20 guests" is not. */
const EXPECTING = "(?:(?:who|she|wife|guest|woman|lady|customer|diner|mother|mum|mom|friend|sister|daughter|someone|somebody|partner)(?:['’]?s|\\s+is|\\s+are|\\s+was)?|be|while|when|if)\\s+expecting(?!\\s+(?:\\w+\\s+){0,2}(?:\\d+|guests?|people|deliver\\w*|shipments?|orders?|company|visitors?|wines?|bottles?|cases?)\\b)";

const HEALTH = new RegExp("\\b(?:"
  + [
    "allerg\\w*", "anaphyla\\w*", "intoleran\\w*", "sensitiv(?:e|ity)\\s+to", "react(?:s|ion|ions)?\\s+(?:badly\\s+)?to",
    "hives", "rash(?:es)?", "itch\\w*", "sneez\\w*", "swell(?:s|ing)?", "flush(?:es|ed|ing)", "breaks?\\s+out", "nausea\\w*", "vomit\\w*", "reflux", "heartburn", "ibs", "crohn\\S*",
    "pregnan\\w*", "expectant", "expecting\\s+(?:a\\s+)?(?:baby|child|mother)", EXPECTING, "nursing", "breast[\\s-]?feed\\w*", "trimester", "postpartum",
    "sul(?:ph|f)(?:ite|ate|ur)s?", "so\\s?[2₂](?!\\w)", "histamines?", "gluten", "co?eliacs?", "lactose", "casein", "isinglass", "fined\\s+with", "finings?",
    "diabet\\w*", "asthma\\w*", "migraines?", "headaches?", "hangovers?", "(?:has|have|with|got)\\s+gout", "epilep\\w*", "cancer", "chemo\\w*", "ulcers?", "cholesterol", "strokes?",
    "diseases?", "illness(?:es)?", "disorders?", "syndrome", `${ORGAN}\\s+(?:problems?|troubles?|conditions?|issues?|failure|transplants?|stones?|patients?|attacks?)`, `(?:bad|weak|failing|sensitive|upset)\\s+${ORGAN}`,
    "medications?", "medicines?", "meds", "antibiotics?", "prescriptions?", "prescribed", "painkillers?", "(?:on|taking|takes)\\s+(?:tablets|pills|drugs)", "blood\\s+(?:thinners?|pressure|sugar)",
    "warfarin", "statins?", "insulin", "metformin", "aspirin", "ibuprofen", "paracetamol", "acetaminophen", "antidepressants?", "anti-?histamines?", "ssris?", "maois?", "lithium", "steroids?", "metronidazole",
    "medical(?:ly)?", "(?:my|her|his|their|our)\\s+doctors?", "sober", "in\\s+recovery", "recovering\\s+(?:from|alcoholics?)",
    "(?<!\\b(?:stock|inventory|cellar|sales)\\s+)health(?:y|ier|iest)?(?!\\s+(?:is|are)\\s+(?:our|the|my)\\s+(?:stock|inventory|cellar|sales)\\b)",
    "kosher", "halal", "calor(?:y|ies)", "keto", "paleo", "low[\\s-]+carb", "diet(?:s|ary)?",
    "(?:nut|peanut|dairy|egg(?:\\s+white)?|milk|fish|shellfish|soya?|wheat|sesame|sugar|additive|preservative|allergen|animal\\s+product)s?[\\s-]+free",
    `free\\s+(?:of|from)\\s+(?:any\\s+)?${AVOIDED}`,
    "(?:contain(?:s|ing)?|traces?\\s+of|without|no|any)\\s+(?:any\\s+)?(?:nuts?|dairy|eggs?|milk|additives|preservatives|allergens)", "nuts?\\s+in\\s+(?:it|them|this|that|the)",
    `${CANNOT}\\s+(?:eat|have|drink|tolerate|touch|do|consume|handle)`, `(?:doesn['’]?t|does\\s+not|won['’]?t|never)\\s+(?:eat|have|drink|touch|do|tolerate)s?\\s+(?:any\\s+)?${AVOIDED}`,
    `(?:don['’]?t|do\\s+not)\\s+(?:eat|drink|touch|tolerate)\\s+(?:any\\s+)?${AVOIDED}`, `(?:avoid(?:s|ing)?|off|gave\\s+up|given\\s+up|cut\\s+out)\\s+(?:all\\s+|any\\s+)?${AVOIDED}`,
    "unsafe", "safest", "safer", "safe(?:ly)?\\s+(?:for|to|with|if|when|during)",
    "for\\s+(?:a|an|the|my|our|her|his|their)?\\s*(?:child|children|kids?|toddler|baby|minors?)", "under-?age\\w*", "teen(?:s|agers?|aged?)?", "under[\\s-]?(?:18|21)s",
  ].join("|") + ")(?![\\p{L}\\p{N}])", "iu");
const ASKS_IF_SAFE = /\b(?:is|are)\b.*\bsafe\s*[?.!]*\s*$/i;
/** "A 17 year old" is a person. "A 10 year old Barolo" is a wine and "a 2 year old cheddar" is a cheese. */
const YOUNG_PERSON = /\b(?:an?|my|our|his|her|their|the)\s+(?:\d|1\d|20)[\s-]*(?:years?|yrs?)[\s-]*olds?\b(?=\s*(?:$|[?.!,;])|\s+(?:to|who|and|or|have|has|drink|drinks|try|with|at|in|on|is|guest|girl|boy|son|daughter|kid|child|person|customer|diner)\b)/i;

/** Something to eat. "Vegan" before one of these is about the plate, and before anything else about the wine or the person. */
const FOOD_WORDS = "food|dish|dishes|meal|meals|menu|mains?|starters?|appeti[sz]ers?|course|courses|dinner|lunch|brunch|plate|platter|feast|buffet|banquet|curry|curries|burgers?|pasta|lasagn[ae]|pizzas?|chill?i|stews?|risotto|cheese|cheeses|tacos?"
  + "|burritos?|enchiladas?|quesadillas?|ramen|noodles?|sushi|salads?|soups?|pies?|roasts?|tarts?|bowls?|wellington|sandwich(?:es)?|wraps?|sausages?|steaks?|meatballs?|bacon|moussaka|paella|gumbo|chowder|casserole|bake|gratin"
  + "|quiche|omelettes?|dumplings?|gnocchi|ravioli|spaghetti|macaroni|mac|falafel|hummus|kebabs?|skewers|tagine|biryani|dal|daal|stir[\\s-]?fry|pad\\s+thai|tempura|tofu|tempeh|seitan|beans?|lentils?|chickpeas?|mushrooms?|truffles?"
  + "|aubergine|eggplant|cauliflower|squash|pumpkin|peppers?|potato(?:es)?|rice|bread|canap[eé]s?|tapas|mezze|desserts?|cakes?|brownies?|puddings?|ice\\s+cream|chocolate|cookies?|pancakes?|breakfast|snacks?|barbecue|bbq|parmigiana|bolognese|carbonara|pesto|tasting\\s+menu";
const FOOD = new RegExp(`^(?:${FOOD_WORDS})$`, "iu");
/** What follows a diet word, up to the food it describes. These end it first: the wine itself, the person drinking it, or a new part of the sentence. */
const NOT_FOOD = new Set(("wine wines red reds white whites rose rosé rosés sparkling bubbles champagne orange dry sweet light full bottle bottles pour glass option options choice choices one ones "
  + "guest guests customer customers diner diners person people friend friends table party couple family man woman lady sister brother friendly certified safe suitable approved diet diets "
  + "and or but with for in at on that which who we do does is are please too also then so to of from under").split(" "));
/** "Red curry" is a dish, so its color ends nothing. */
const COLOURED_DISH = /^(?:red|green|yellow|white|sweet)\s+(?:thai\s+)?(?:curry|curries|peppers?|potato(?:es)?|beans?|lentils?|corn|pizza|chocolate)\b/i;
const MAX_WORDS_TO_THE_FOOD = 4;

function namesFood(after: string): boolean {
  if (/^\s*[-,;:.!?]/.test(after)) return false;
  if (COLOURED_DISH.test(after.trim())) return true;
  for (const word of after.trim().split(/\s+/).slice(0, MAX_WORDS_TO_THE_FOOD)) {
    const plain = word.replace(/[^\p{L}\p{M}-]/gu, "").toLowerCase();
    if (FOOD.test(plain)) return true;
    if (plain === "" || NOT_FOOD.has(plain) || plain !== word.toLowerCase()) return false;
  }
  return false;
}

function dietIsAboutTheWine(text: string): boolean {
  return [...text.matchAll(/\b(?:vegan|vegetarian)(s?)\b/gi)].some((said) => said[1] !== "" || !namesFood(text.slice(said.index + said[0].length)));
}

export function asksAboutHealthOrDiet(text: string): boolean {
  return HEALTH.test(text) || ASKS_IF_SAFE.test(text) || YOUNG_PERSON.test(text) || dietIsAboutTheWine(text);
}

const PERSON = /\b(?:guests?|customers?|diners?|patrons?|someone|somebody|anyone|person|people|she|he|her|him|wife|husband|partner|mother|father|mum|mom|dad|sister|brother|son|daughter|friends?|woman|lady|man|child)\b/i;
const RULED_OUT_FOOD = new RegExp(`^not\\s+${AVOIDED}$`, "i");
/** Words that go unused beside a person and still say nothing about their health: the occasion, the money, how the food is cooked and how a wine tastes. */
const HARMLESS = new Set(("not no order ordered ordering orders eat eats eating ate have having had serve served serving choose chose chosen picked pick start starting bring bringing brought ask asks asked asking said says loves love loved special occasion birthday anniversary "
  + "wedding celebration celebrating dinner lunch tonight today evening night date romantic business regular vip new cheap cheaper cheapest inexpensive affordable budget expensive pricey premium value under over about around dollars euros pounds "
  + "nice good great fancy interesting unusual different fun classic safe-bet popular favourite favorite easy drinking big bold rich heavy lighter heavier soft smooth crisp fresh bright elegant oak oaky oaked unoaked tannin tannins tannic acid acidity acidic "
  + "fruit fruity jammy juicy buttery creamy smoky spicy earthy mineral minerality floral funky natural organic biodynamic old aged young local rare medium well done grilled roasted roast fried baked braised smoked cooked sauce sides side open opened "
  + "something anything more less much many too bottle glass by from").split(" "));
const isHarmless = (word: string) => HARMLESS.has(word) || FOOD.test(word) || !/\p{L}/u.test(word);

/**
 * Asked once the search has run. A food it was told to leave out and could not
 * check, or a word beside a person that nothing here knows, may be an allergy
 * or an illness this file has no word for.
 */
export function leavesHealthOpen(query: string, { notUsed, unclear }: { notUsed: readonly string[]; unclear: readonly string[] }): boolean {
  if ([...notUsed, ...unclear.map((said) => `not ${said}`)].some((said) => RULED_OUT_FOOD.test(said))) return true;
  return PERSON.test(query) && notUsed.some((said) => !said.toLowerCase().split(/[\s-]+/).every(isHarmless));
}

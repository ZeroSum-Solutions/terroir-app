/**
 * Whether words ask what a wine means for someone's health or diet. Terroir
 * records none of that, so such a question is never answered with a wine: a
 * list under "safe for a shellfish allergy" would read as a promise. Both the
 * guided parser and the find_wines tool ask this, because a live model hands
 * the tool the same words a person typed.
 *
 * No list of words is complete, and nothing rests on this one being so. It
 * catches a health word that is also on a label or in a dish, and picks the
 * reply. A word it misses is still one the search could not check, and then
 * find_wines lists no wine either.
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

/** "VÉGAN" and "Végan" read as the plain word, whatever dash is used and with nothing hidden inside. */
export const plain = (text: string) => text.replace(/\p{Cf}/gu, "").normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g, "-").normalize("NFD").replace(/\p{M}/gu, "");

/** The food is the whole of what is asked. "Does rack 1 have Oyster Bay" goes on to a name. */
const FOOD_ASKED = `(?:(?:any|some|added|much|real|residual|traces?\\s+of|a\\s+(?:bit|lot)\\s+of|(?:cow|goat)['’]?s)\\s+)*${AVOIDED}(?:\\s+whites?)?(?=\\s*(?:$|[?.!,;])|\\s+(?:in|inside|or|and)\\b)`;
const HOLDS = "(?:have|has|got|contain|contains|include|includes|use|uses)";
/** Who may have food without it being in a wine: us, a guest, a dish, a place. */
const NOT_A_WINE = `(?:we|you|i|they|guests?|customers?|diners?|tables?|that|which|who|with|for|bar|cellar|kitchen|rack|bin|shelf|fridge|cooler|freezer|pantry|room|restaurant|${FOOD_WORDS})\\b`;
const IN_A_PLACE = `in(?:side)?\\s+(?!stock\\b|(?:the\\s+|our\\s+)?(?:\\S+\\s+)?(?:kitchen|fridge|cellar|bar|cooler|freezer|pantry|(?:red|white)\\s+wine|sauce|gravy|tonight|today|batter|${FOOD_WORDS})\\b)\\S`;
const FOOD_IN_A_WINE = new RegExp([
  `^\\s*(?:(?:and|so|but|ok|okay|hey|hi|do\\s+you\\s+know\\s+if)[\\s,]+)*(?:(?:does|do|did|has|have)\\s+)?(?:(?!${NOT_A_WINE})\\S+\\s+){1,7}?${HOLDS}\\s+${FOOD_ASKED}`,
  `^\\s*(?:which|what)\\s+(?:(?!${NOT_A_WINE})\\S+\\s+){1,4}?${HOLDS}\\s+${FOOD_ASKED}`,
  `\\bhow\\s+much\\s+${AVOIDED}\\s+(?:does|do|has)\\s+(?!${NOT_A_WINE})`, `\\b(?:is|are|any|how\\s+much)\\s+(?:there\\s+)?(?:(?:any|some|a\\s+bit\\s+of)\\s+)?${AVOIDED}(?:\\s+whites?)?\\s+(?:(?:is|are)\\s+)?(?:there\\s+)?${IN_A_PLACE}`,
  `^\\s*(?:is|are|was|were)\\s+(?:(?!${NOT_A_WINE})\\S+\\s+){1,7}?made\\s+(?:with|from|using)\\s+${FOOD_ASKED}`,
  // "Fish in Hill Red?", "Merlot, any fish?", "a red with fish in it", "which of the reds you have contain fish".
  `^\\s*(?:(?:any|what|some)\\s+)?${AVOIDED}\\s+(?:is\\s+)?${IN_A_PLACE}\\S*(?:\\s+\\S+){0,3}\\s*$`, `^(?!.*\\b(?:for|with|which|or|something)\\b)[^,:-]{1,40}[,:-]\\s*(?:any\\s+)?${AVOIDED}\\s*\\?+\\s*$`,
  `\\b(?:wines?|reds?|whites?|ros[eé]s?)\\s+(?:with\\s+(?:any\\s+)?${AVOIDED}\\s+in(?:\\s+(?:it|them))?\\s*[?.!]*$|(?:that|which)\\s+(?:has|have|contains?)\\s+${FOOD_ASKED})`,
  `^(?!.*\\b(?:${FOOD_WORDS}|guests?)\\b.*\\bcontain).*\\bcontains?\\s+${FOOD_ASKED}`, `^\\s*(?:which|what)\\s+(?:wines?|reds?|whites?)\\s+(?:is|are|was|were)\\s+made\\s+(?:with|from|using)\\s+${FOOD_ASKED}`,
].join("|"), "iu");
const AVOIDED_FOOD = new RegExp(`\\b${AVOIDED}(?![\\p{L}\\p{N}])`, "iu");
/** Whether a food people avoid is named at all: "Milk & Honey" does. */
export const namesFoodPeopleAvoid = (text: string) => AVOIDED_FOOD.test(text);

export function asksAboutHealthOrDiet(text: string): boolean {
  const said = plain(text);
  return HEALTH.test(said) || FOOD_IN_A_WINE.test(said) || ASKS_IF_SAFE.test(said) || YOUNG_PERSON.test(said) || dietIsAboutTheWine(said);
}

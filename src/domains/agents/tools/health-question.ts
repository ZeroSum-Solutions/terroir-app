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
const AVOID_SHORT = "almonds?|cashews?|pistachios?|crustaceans?|molluscs?|mollusks?|sea\\s?food|animal\\s+products?";
const CANNOT = "(?:can(?:\\s?no|['’])?t|must\\s?n['’]?o?t|must\\s+not|should\\s?n['’]?t|should\\s+not|(?:not|isn['’]?t|aren['’]?t)\\s+(?:allowed|supposed|able|meant)\\s+to|unable\\s+to)";
const ORGAN = "(?:kidneys?|livers?|hearts?|stomach|gut|bowel|bladder|lungs?|thyroid|skin)";
/** Said of a person, "expecting" is a pregnancy. "We're expecting 20 guests" is not. */
const EXPECTING = "(?:(?:who|she|wife|guest|woman|lady|customer|diner|mother|mum|mom|friend|sister|daughter|someone|somebody|partner)(?:['’]?s|\\s+is|\\s+are|\\s+was)?|be|while|when|if)\\s+expecting(?!\\s+(?:\\w+\\s+){0,2}(?:\\d+|guests?|people|deliver\\w*|shipments?|orders?|company|visitors?|wines?|bottles?|cases?)\\b)";

/** Said of a person, "carrying" is a pregnancy. "Who is carrying Domaine Test" is a supplier: a name or a noun after it ends the reading. */
const CARRYING = "(?:who|she|he|that|i|we|wife|girlfriend|partner|daughter|sister|friend|guest|mum|mom|mother|lady|woman)(?:['’]?(?:m|s|re)|\\s+(?:is|am|are|was))?\\s+carrying(?=\\s*(?:$|[?.!,;])|\\s+(?:and|but|so|or|then|now|at|this|right|currently|too)\\b)";

/** Pregnancy, driving, recovery and medicine, said the way people say them without the plain word. */
const NEW_HARD = [
  "with\\s+child", "(?:mum|mom|mother|mama|mommy)s?[\\s-]+to[\\s-]+be", CARRYING, "carrying\\s+(?:a\\s+|her\\s+)?(?:child|baby|twins)",
  "(?:\\d+|[a-z]+)\\s+(?:weeks?|months?)\\s+(?:along|gone|pregnant)", "baby\\s?bump", "baby\\s+on\\s+board", "bun\\s+in\\s+the\\s+oven",
  `${AVOIDED}\\s+(?:sensitivit(?:y|ies)|issues?|problems?|thing)`, "sensitivit(?:y|ies)",
  "(?:with|on|taking|takes?|took)\\s+(?:her|his|my|their|our)\\s+(?:tablets?|pills?|meds|medication|drugs|prescription)", "(?:her|his|my|their|our)\\s+(?:tablets?|pills?)", "tak(?:e|es|ing)\\s+(?:a\\s+|the\\s+|some\\s+)?(?:tablets?|pills?)",
  "(?:contain(?:s|ing)?|have|has|includes?|uses?)\\s+(?:any\\s+|some\\s+)?(?:peanuts?|tree\\s+nuts|nuts|shell\\s?fish|sesame|wheat|dairy|lactose|gluten|sul(?:ph|f)ites?)", `contain(?:s|ing)?\\s+(?:any\\s+)?(?:soya?|fish|milk|eggs?|${AVOID_SHORT})`,
  "ingredients?", "cirrhosis", "hepatitis", "pancreatitis", "hypertension", "(?:on|taking)\\s+(?:blood\\s+thinners|antibiotics)",
  "(?:drink|drank|drinks|drinking|have|having|had|glass(?:es)?|bottles?|wine|sips?|beers?|pints?|cocktails?)\\b(?:\\s+\\S+){0,6}?\\s+(?:and|then|before|after|but)\\s+(?:i\\s+|we\\s+|she\\s+|he\\s+)?(?:still\\s+|then\\s+)?(?:can\\s+|could\\s+|will\\s+|to\\s+|be\\s+able\\s+to\\s+)?driv(?:e|ing)(?=\\s*(?:$|[?.!,;])|\\s+(?:home|back|afterwards?|later|after|tonight|to|myself|safely|a\\s+car|the\\s+car)\\b)",
  "driv(?:e|ing)\\s+(?:after|home|afterwards|later)", "(?:safe|ok|okay|fine|legal)\\s+to\\s+driv\\w*", "drink[\\s-]?driv\\w*", "drunk[\\s-]?driv\\w*", "designated\\s+driver", "dui", "dwi",
  "breathalys\\w*", "blood\\s+alcohol", "legal\\s+(?:driving\\s+)?limit", "(?:glass(?:es)?|drinks?|drunk|bottles?)\\b[^.?!]*\\bover\\s+the\\s+limit",
  "(?<!\\bnon[\\s-])alcoholics?", "alcoholism", "addict\\w*", "rehab\\w*", "sobriety", "relaps\\w*", "(?:12|twelve)[\\s-]?step", "(?:quit|quitting|stop|stopped|stopping|give|giving)\\s+(?:up\\s+)?drinking",
];

/** Health words that no wine name is likely to carry. A question with one is a health question wherever it is asked. */
const HARD_TERMS = [
    "allerg\\w*", "anaphyla\\w*", "intoleran\\w*", "sensitiv(?:e|ity)\\s+to", "react(?:s|ion|ions)?\\s+(?:badly\\s+)?to",
    "hives", "rash(?:es)?", "itch\\w*", "sneez\\w*", "swell(?:s|ing)?", "flush(?:es|ed|ing)", "breaks?\\s+out", "nausea\\w*", "vomit\\w*", "reflux", "heartburn", "ibs", "crohn\\S*",
    "pregnan\\w*", "expectant", "expecting\\s+(?:a\\s+)?(?:baby|child|mother)", EXPECTING, "nursing", "breast[\\s-]?feed\\w*", "trimester", "postpartum",
    "sul(?:ph|f)(?:ite|ate|ur)s?", "so\\s?[2₂](?!\\w)", "histamines?", "gluten", "co?eliacs?", "lactose", "casein", "isinglass", "fined\\s+with", "finings?",
    "diabet\\w*", "asthma\\w*", "migraines?", "headaches?", "hangovers?", "(?:has|have|with|got)\\s+gout", "epilep\\w*", "cancer", "chemo\\w*", "ulcers?", "cholesterol", "strokes?",
    "diseases?", "illness(?:es)?", "disorders?", "syndrome", `${ORGAN}\\s+(?:problems?|troubles?|conditions?|issues?|failure|transplants?|stones?|patients?|attacks?)`, `(?:bad|weak|failing|sensitive|upset)\\s+${ORGAN}`,
    "medications?", "medicines?", "meds", "antibiotics?", "prescriptions?", "prescribed", "painkillers?", "(?:on|taking|takes)\\s+(?:tablets|pills|drugs)", "blood\\s+(?:thinners?|pressure|sugar)",
    "warfarin", "statins?", "insulin", "metformin", "aspirin", "ibuprofen", "paracetamol", "acetaminophen", "antidepressants?", "anti-?histamines?", "ssris?", "maois?", "lithium", "steroids?", "metronidazole",
    "medical(?:ly)?", "(?:my|her|his|their|our)\\s+doctors?", "in\\s+recovery", "recovering\\s+(?:from|alcoholics?)",
    "(?:nut|peanut|dairy|egg(?:\\s+white)?|milk|fish|shellfish|soya?|wheat|sesame|sugar|additive|preservative|allergen|animal\\s+product)s?[\\s-]+free",
    `free\\s+(?:of|from)\\s+(?:any\\s+)?${AVOIDED}`,
    "(?:contain(?:s|ing)?|traces?\\s+of|without|no|any)\\s+(?:any\\s+)?(?:nuts?|dairy|eggs?|milk|additives|preservatives|allergens)", "nuts?\\s+in\\s+(?:it|them|this|that|the)",
    `${CANNOT}\\s+(?:eat|have|drink|tolerate|touch|do|consume|handle)`, `(?:doesn['’]?t|does\\s+not|won['’]?t|never)\\s+(?:eat|have|drink|touch|do|tolerate)s?\\s+(?:any\\s+)?${AVOIDED}`,
    `(?:don['’]?t|do\\s+not)\\s+(?:eat|drink|touch|tolerate)\\s+(?:any\\s+)?${AVOIDED}`, `(?:avoid(?:s|ing)?|off|gave\\s+up|given\\s+up|cut\\s+out)\\s+(?:all\\s+|any\\s+)?${AVOIDED}`,
    "unsafe", "safest", "safer", "safe(?:ly)?\\s+(?:for|to|with|if|when|during)",
    ...NEW_HARD,
  ];
/** Words that can also be on a label or a menu, or are only about who drinks. They count where the wine is not yet known. */
const SOFT_TERMS = [
  "(?<!\\b(?:stock|inventory|cellar|sales)\\s+)health(?:y|ier|iest)?(?!\\s+(?:is|are)\\s+(?:our|the|my)\\s+(?:stock|inventory|cellar|sales)\\b)",
  "kosher", "halal", "calor(?:y|ies)", "keto", "paleo", "low[\\s-]+carb", "diet(?:s|ary)?", "sober",
  "for\\s+(?:a|an|the|my|our|her|his|their)?\\s*(?:child|children|kids?|toddler|baby|minors?)(?!\\s+(?:shower|party|parties|christening|back|lamb|spinach|carrots?|corn|greens|kale|potatoes|artichokes?|squid|octopus|arugula|leeks?|beets?|bok|gem|romaine|goat)\\b)",
  "under-?age\\w*", "teen(?:s|agers?|aged?)?", "under[\\s-]?(?:18|21)s",
];
const termsRegex = (terms: readonly string[]) => new RegExp("\\b(?:" + terms.join("|") + ")(?![\\p{L}\\p{N}])", "iu");
const HEALTH = termsRegex([...HARD_TERMS, ...SOFT_TERMS]);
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

/** "VÉGAN" and "Végan" read as the plain word. */
export const plain = (text: string) => text.normalize("NFKC").replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-").normalize("NFD").replace(/\p{M}/gu, "");

export function asksAboutHealthOrDiet(text: string): boolean {
  const said = plain(text);
  return HEALTH.test(said) || ASKS_IF_SAFE.test(said) || YOUNG_PERSON.test(said) || dietIsAboutTheWine(said);
}

/**
 * A diet or age word written as part of a capitalised name: "Vegan Red", "Healthy
 * Vines", "Sober Sparkling". Spelled any other way, or with nothing after it, it
 * is about the wine or the person.
 */
const NAMED_AFTER_DIET = /\b(?:Vegan|Vegetarian|Kosher|Halal|Keto|Paleo|Healthy|Sober|Diet|Teen|Teens)\s+(?=\p{Lu}\p{Ll})(?!Wines?\b)/gu;

/**
 * Whether a question is about allergy, intolerance, medicine, pregnancy, diet, age,
 * driving after drinking or recovery, which no answer can safely give. It runs where
 * the stock is not known, so it can't tell a wine named Vegan Red from a question
 * about veganism by looking the name up. It reads a diet or age word as a name only
 * when it is capitalised and followed by another capitalised word, and a word it
 * refuses by mistake costs one pointer to the label, never a promise.
 */
export function asksForHealthAdvice(text: string): boolean {
  const said = plain(text);
  return asksAboutHealthOrDiet(said.replace(NAMED_AFTER_DIET, " "));
}

/** Words that carry a refused question on to the next message: a person, "too", "same". */
const CARRIES_ON = /\b(?:her|hers|him|his|she|he|they|them|their|guest|friend|mum|mom|wife|husband|partner|same|too|also|again|instead)\b|^\s*(?:and|what\s+about|how\s+about|so|ok(?:ay)?)\b/i;

/**
 * Whether a message goes on with a health question that was refused one message
 * earlier. "What about the Merlot for her?" names no health word, but the person it
 * is about was named in the turn before. A message with a new subject is not held back.
 */
export function continuesHealthQuestion(previous: string, text: string): boolean {
  return asksForHealthAdvice(previous) && !asksForHealthAdvice(text) && CARRIES_ON.test(plain(text));
}

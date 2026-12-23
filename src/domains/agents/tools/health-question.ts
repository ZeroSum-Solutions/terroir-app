/**
 * Whether words ask what a wine means for someone's health or diet. Terroir
 * records none of that, so such a question is never answered with a wine: a
 * list under "safe for a shellfish allergy" would read as a promise. Both the
 * guided parser and the find_wines tool ask this, because a live model hands
 * the tool the same words a person typed.
 */

const HEALTH = new RegExp("\\b(?:"
  + [
    "allerg\\w*", "anaphyla\\w*", "intoleran\\w*", "sensitiv(?:e|ity)\\s+to", "react(?:s|ion|ions)?\\s+(?:badly\\s+)?to",
    "pregnan\\w*", "expectant", "expecting\\s+(?:a\\s+)?(?:baby|child|mother)", "breast[\\s-]?feed\\w*", "trimester",
    "sul(?:ph|f)(?:ite|ate|ur)s?", "histamines?", "gluten", "co?eliacs?", "lactose", "casein", "isinglass",
    "diabet\\w*", "asthma\\w*", "migraines?", "headaches?", "hangovers?", "(?:has|have|with|got)\\s+gout", "epilep\\w*", "medications?", "medicines?", "antibiotics?", "blood\\s+(?:thinners?|pressure)",
    "medical(?:ly)?", "(?<!\\b(?:stock|inventory|cellar|sales)\\s+)health(?:y|ier|iest)?(?!\\s+(?:is|are)\\s+(?:our|the|my)\\s+(?:stock|inventory|cellar|sales)\\b)", "kosher", "halal", "calor(?:y|ies)", "keto",
    "(?:nut|dairy|egg|milk|fish|shellfish|soy|wheat|additive|preservative)s?[\\s-]+free", "free\\s+(?:of|from)\\s+(?:any\\s+)?(?:nuts?|dairy|eggs?|milk|fish|additives|preservatives)",
    "(?:contain(?:s|ing)?|traces?\\s+of|without|no|any)\\s+(?:any\\s+)?(?:nuts?|dairy|eggs?|milk|additives|preservatives|allergens)", "nuts?\\s+in\\s+(?:it|them|this|that|the)",
    "(?:can(?:no|['’])?t|must\\s?n['’]?o?t|shouldn['’]?t|not\\s+(?:allowed|supposed)\\s+to)\\s+(?:eat|tolerate)", "unsafe",
    "safe(?:ly)?\\s+(?:for|to|with|if|when|during)", "for\\s+(?:a|an|the|my|our|her|his|their)?\\s*(?:child|children|kids?|toddler|baby|minors?|under-?age\\w*)",
  ].join("|") + ")\\b", "i");
const ASKS_IF_SAFE = /\b(?:is|are)\b.*\bsafe\s*[?.!]*\s*$/i;

/** "Vegan" after one of these is about the plate: "goes with a vegan curry". */
const SERVED_WITH = /\b(?:with|for|alongside|against|suits?|compl[ei]ments?|eating|having|serving|serve|ordered|ordering)\s+(?:(?:a|an|the|our|my|some|this|that|their|his|her)\s+)?(?:[\p{L}-]+\s+)?$/iu;
const FOOD = /^\s+(?:food|dish(?:es)?|meals?|menu|mains?|starters?|curry|curries|burgers?|pasta|lasagn[ae]|pizza|chill?i|stew|risotto|cheese|tacos?|ramen|sushi|salad|soup|pie|roast|tart|bowl)\b/i;
/** And these after it are not food: the wine itself, or the person drinking it. */
const NOT_FOOD = new Set(("wine wines red reds white whites rose rosé rosés sparkling bubbles champagne orange dry sweet light full bottle bottles pour glass option options choice choices one ones "
  + "guest guests customer customers diner diners person people friend friends table party couple man woman lady friendly certified safe suitable approved "
  + "and or but with for in at on that which who we do does is are please too also then so to").split(" "));

function dietIsAboutTheWine(text: string): boolean {
  for (const said of text.matchAll(/\b(?:vegan|vegetarian)(s?)\b/gi)) {
    const after = text.slice(said.index + said[0].length), next = /^\s+([\p{L}\p{M}]+)/u.exec(after)?.[1].toLowerCase();
    if (said[1] === "" && (FOOD.test(after) || (next !== undefined && !NOT_FOOD.has(next) && SERVED_WITH.test(text.slice(0, said.index))))) continue;
    return true;
  }
  return false;
}

export function asksAboutHealthOrDiet(text: string): boolean {
  return HEALTH.test(text) || ASKS_IF_SAFE.test(text) || dietIsAboutTheWine(text);
}

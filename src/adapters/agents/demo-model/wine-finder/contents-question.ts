import { parseQuery } from "@/domains/wine-knowledge/parse-query";

/**
 * Asks what is in a wine: "Does Hill Red have milk?", "Which reds contain fish?".
 * It goes by the shape of the question, whatever is asked for. Only grapes and
 * styles are recorded, so only those are still looked up.
 */
const HOLDS = "(?:have|has|got|contain(?:s|ing)?|includes?)";
const WINES = "(?:wines?|reds?|whites?|ros[eé]s?|bottles?)";
/** A place, or us, may have a wine without it being in one. */
const PLACE = "(?:cellars?|bars?|racks?|bins?|shelf|shelves|fridge|cooler|(?:store)?room|storage|store|kitchen|basement|warehouse|cabinet|walls?|(?<!cellar\\s)doors?|walk[\\s-]ins?)";
const CODE = "(?:\\d{1,3}[a-z]?|[a-z][\\s-]?\\d{1,3})";
/** The place that is asked about, up to what it holds: "the main wine cellar", "Rack 1", "2B". Not "Hill Red in the cellar". */
const ASKED_PLACE = `(?:(?:the|our|this)\\s+)?(?:(?:(?!(?:in|at|on|from|of)\\b)\\S+\\s+){0,3}${PLACE}(?:\\s+${CODE})?|${CODE})\\s+(?:still\\s+)?`;
const ASKS_WHAT_IT_HOLDS = new RegExp([
  `^\\s*(?:(?:and|so|ok|okay|but|also|hey)[\\s,]+)*(?:does|do|did|has|have)\\s+(?!(?:we|you|i|they)\\b)(?!${ASKED_PLACE}${HOLDS}\\b)\\S.*?\\s${HOLDS}\\s+(.+)$`,
  `^\\s*(?:which|what|how\\s+many)\\s+(?:open\\s+)?${WINES}\\s+(?:in\\s+stock\\s+)?${HOLDS}\\s+(.+)$`,
  "\\b(?:contain(?:s|ing)?|made\\s+(?:from|of|with|using))\\s+(.+)$", `\\b${WINES}\\s+(?:that|which)\\s+(?:has|have)\\s+(.+)$`,
  "\\b(?:with|has|have)\\s+(.+?)\\s+in(?:\\s+(?:it|them))?\\s*[?.!]*$",
].join("|"), "iu");
/** "In it", "in this bottle", "how is it made": nothing recorded answers these, unless they ask how much is left. */
const IN_THE_WINE = new RegExp([
  /\bin\s+(?:it|them|(?:a|the|this|that)\s+(?:(?:open\s+)?bottle|wine|glass)(?:\s+of\s+.+)?)\s*[?.!]*$|\bmade(?:\s+(?:from|of|with))?\s*[?.!]*$/.source,
  `^(?!.*\\b${PLACE}\\b).*\\bcontains?\\s*[?.!]*$`,
].join("|"), "iu");
/** How full a bottle is. "How much sugar is in the bottle" is not that. */
const POLITELY = "^\\s*(?:(?:can|could)\\s+you\\s+)?(?:(?:please\\s+)?(?:tell|show)\\s+(?:me|us)\\s+)?";
const LEFT = "(?:left|remaining)";
const THE_BOTTLE = "(?:the|this|that)\\s+(?:open\\s+)?bottle(?:\\s+of\\s+(?:(?!(?:and|but|or)\\s+(?:does|do|is|has|are|what|how)\\b)[^,;.?!])+)?";
const HOW_MUCH_LEFT = new RegExp([
  `${POLITELY}how\\s+(?:much(?:\\s+wine)?|many\\s+(?:ml|cl|oz|ounces|glasses|pours))\\s+(?:is|are)\\s+(?:still\\s+)?(?:${LEFT}\\s+)?in\\s+${THE_BOTTLE}\\s*[?.!]*$`,
  // "How much sugar is left in it" is not about the bottle.
  `${POLITELY}how\\s+much(?:\\s+wine)?\\s+is\\s+(?:still\\s+)?${LEFT}\\s+in\\s+it\\s*[?.!]*$`,
  `${POLITELY}what(?:['’]?s|\\s+is)\\s+(?:still\\s+)?${LEFT}\\s+in\\s+(?:it|${THE_BOTTLE})\\s*[?.!]*$`,
  `${POLITELY}is\\s+there\\s+(?:any|some)(?:\\s+wine)?\\s+${LEFT}\\s+in\\s+(?:it|${THE_BOTTLE})\\s*[?.!]*$`,
].join("|"), "iu");
const IN_IT = /\s+in\s+(?:it|them)\s*[?.!]*$/iu;
/** What we have says nothing of what a wine has. */
const WE_HAVE = /\b(?:(?:do|have)\s+(?:we|you|i|they)(?:\s+still)?(?:\s+(?:have|got))?|(?:we|you|i|they)\s+have(?:\s+got)?)\b/giu;
/** What is had is bottles or stock, or it says what happened: "Which wines have arrived". "A lot of sugar" is neither. */
const NOT_CONTENTS = /\b(?:bottles?|btls?|cases?|stock|sealed|open|fewer|more|less|been|arrived?|come|came|sold|moved|packages?|lots?(?!\s+of\b)|got\s+left)\b/iu;
/** Whole, because a "histamine count" is in the wine, and so is the sugar of "sugar left". */
const ASKS_FOR_A_RECORD = /^\s*(?:any|(?:(?:any|some|none|only|just|\d+|one|two|three)\s+)*(?:left|remaining)(?:\s+(?:in|at|on)\b.*)?|(?:(?:an?|any|the)\s+)?(?:count|location|variance))\s*[?.!]*$/iu;
const FOR_A_DISH = /\b(?:goes?|pairs?|pairing|match(?:es)?|dish|menu|guests?|deliver(?:y|ies)|shipments?)\b/iu;

export function asksWhatAWineContains(said: string): boolean {
  if (FOR_A_DISH.test(said)) return false;
  const inTheWine = IN_THE_WINE.test(said) && !HOW_MUCH_LEFT.test(said);
  // A grape is on record however it is asked for: "Which wines have Syrah in them?"
  if (inTheWine && !IN_IT.test(said)) return true;
  const held = ASKS_WHAT_IT_HOLDS.exec(said.replace(WE_HAVE, " "))?.slice(1).find((words) => words !== undefined)?.replace(IN_IT, "");
  if (held === undefined || NOT_CONTENTS.test(held) || ASKS_FOR_A_RECORD.test(held)) return inTheWine;
  const { terms, ignored, unclear } = parseQuery(held, new Set(), () => false);
  return terms.length === 0 || ignored.length + unclear.length > 0 || terms.some(({ kind }) => kind !== "grape" && kind !== "fact");
}

/** Bottles are in a place or a size: "How many bottles of Barolo are in 2B?", "any bottles of Barolo in magnum". */
const BOTTLES_OF = /\b(?:bottles?|btls?|cases?)\s+of\b.*\bin\b|^\s*how\s+many\s+(?:bottles|btls|cases)\s+are\b.*\bin\b/iu;
/** "In the magnum" is in one bottle. The whole of what follows "in", because "19 Crimes" is a wine: "How many Barolo are in 2B?" */
const CODE_OR_SIZE = `(?:(?:the\\s+)?${CODE}|magnums?|halves|jeroboams?)\\s*[?.!]*$`;
/** "Is there milk in Hill Red?", for when nothing here has those names. */
export const asksWhatIsInIt = (said: string) => !BOTTLES_OF.test(said) && new RegExp(`^(?!.*\\b(?:do|have)\\s+(?:we|you)\\b).*(?<!walk[\\s-])\\bin\\s+(?!stock\\b|total\\b|all\\b|${CODE_OR_SIZE}|.*\\b${PLACE}\\b)\\S`, "iu").test(said) && !HOW_MUCH_LEFT.test(said);
/** "How many bottles of Barolo are left?" asks for a count and nothing else. */
const ONLY_COUNTS = /^\s*(?:how\s+many\s+(?:(?:bottles|cases)\s+of\s+)?(?:(?!(?:in|for|with|that|which|can)\b)\S+\s+){1,5}(?:(?:are\s+)?(?:still\s+)?(?:left|open)|(?:are\s+)?in\s+stock|do\s+we\s+have|have\s+we\s+got)|(?:which|what)\s+bottles\s+(?:are|(?:do\s+we\s+have|have\s+we\s+got))\s+open)\s*[?.!]*$/iu;
/** Added when a lookup found nothing, so it never reads as "there is none in it". */
export const notAnAnswer = (said: string) => (ONLY_COUNTS.test(said) ? "" : ` ${NOT_AN_ANSWER}`);
const NOT_AN_ANSWER = "That says nothing about what is in a wine or who it suits. For that, check the label or ask the producer.";

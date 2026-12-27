import { parseQuery } from "@/domains/wine-knowledge/parse-query";

/**
 * Asks what is in a wine: "Does Hill Red have milk?", "Which reds contain fish?".
 * It goes by the shape of the question, whatever is asked for. Only grapes and
 * styles are recorded, so only those are still looked up.
 */
const HOLDS = "(?:have|has|got|contain(?:s|ing)?|includes?)";
const WINES = "(?:wines?|reds?|whites?|ros[eé]s?|bottles?)";
/** A place, or us, may have a wine without it being in one. */
const PLACE = "(?:cellars?|bars?|racks?|bins?|shelf|shelves|fridge|cooler|room|storage|kitchen)";
const ASKS_WHAT_IT_HOLDS = new RegExp([
  `^\\s*(?:(?:and|so|ok|okay|but|also|hey)[\\s,]+)*(?:does|do|did|has|have)\\s+(?!(?:we|you|i|they)\\b)(?!(?:(?:the|our|this)\\s+)?(?:\\S+\\s+)?${PLACE}\\b)\\S.*?\\s${HOLDS}\\s+(.+)$`,
  `^\\s*(?:which|what|how\\s+many)\\s+(?:open\\s+)?${WINES}\\s+(?:in\\s+stock\\s+)?${HOLDS}\\s+(.+)$`,
  "\\b(?:contain(?:s|ing)?|made\\s+(?:from|of|with|using))\\s+(.+)$", `\\b${WINES}\\s+(?:that|which)\\s+(?:has|have)\\s+(.+)$`,
  "\\b(?:with|has|have)\\s+(.+?)\\s+in(?:\\s+(?:it|them))?\\s*[?.!]*$",
].join("|"), "iu");
/** "In it", "in this bottle", "how is it made": nothing recorded answers these, unless they ask how much is left. */
const IN_THE_WINE = /\bin\s+(?:it|them|(?:a|the|this|that)\s+(?:(?:open\s+)?bottle|wine|glass)(?:\s+of\s+.+)?)\s*[?.!]*$|\bmade(?:\s+(?:from|of|with))?\s*[?.!]*$/iu;
const HOW_MUCH_LEFT = /^\s*how\s+(?:much|many)\b.*\b(?:left|remaining)\s+in\s+(?:the|this|that)\b/iu;
/** What we have says nothing of what a wine has. */
const WE_HAVE = /\b(?:(?:do|have)\s+(?:we|you|i|they)(?:\s+still)?(?:\s+(?:have|got))?|(?:we|you|i|they)\s+have(?:\s+got)?)\b/giu;
/** What is had is bottles or stock, or it says what happened: "Which wines have arrived". */
const NOT_CONTENTS = /\b(?:bottles?|btls?|cases?|stock|sealed|open|left|fewer|more|less|been|arrived?|come|came|sold|moved)\b/iu;
const FOR_A_DISH = /\b(?:goes?|pairs?|pairing|match(?:es)?|dish|menu|guests?|deliver(?:y|ies)|shipments?)\b/iu;

export function asksWhatAWineContains(said: string): boolean {
  if (FOR_A_DISH.test(said)) return false;
  if (IN_THE_WINE.test(said) && !HOW_MUCH_LEFT.test(said)) return true;
  const held = ASKS_WHAT_IT_HOLDS.exec(said.replace(WE_HAVE, " "))?.slice(1).find((words) => words !== undefined);
  if (held === undefined || NOT_CONTENTS.test(held)) return false;
  const { terms, ignored, unclear } = parseQuery(held, new Set(), () => false);
  return terms.length === 0 || ignored.length + unclear.length > 0 || terms.some(({ kind }) => kind !== "grape" && kind !== "fact");
}

/** "Is there milk in Hill Red?", for when nothing here has those names. */
export const asksWhatIsInIt = (said: string) => new RegExp(`^(?!.*\\b(?:do|have)\\s+(?:we|you)\\b).*\\bin\\s+(?!stock\\b|total\\b|all\\b|.*\\b${PLACE}\\b)\\S`, "iu").test(said) && !HOW_MUCH_LEFT.test(said);
/** "How many bottles of Barolo are left?" asks for a count and nothing else. */
const ONLY_COUNTS = /^\s*(?:how\s+many\s+(?:(?:bottles|cases)\s+of\s+)?(?:(?!(?:in|for|with|that|which|can)\b)\S+\s+){1,5}(?:are\s+)?left|(?:which|what)\s+bottles\s+are\s+open)\s*[?.!]*$/iu;
/** Added when a lookup found nothing, so it never reads as "there is none in it". */
export const notAnAnswer = (said: string) => (ONLY_COUNTS.test(said) ? "" : ` ${NOT_AN_ANSWER}`);
const NOT_AN_ANSWER = "That says nothing about what is in a wine or who it suits. For that, check the label or ask the producer.";

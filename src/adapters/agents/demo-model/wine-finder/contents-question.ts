import { parseQuery } from "@/domains/wine-knowledge/parse-query";

/**
 * Asks what is in a wine: "Does Hill Red have milk?", "Which reds contain fish?".
 * It goes by the shape of the question, whatever is asked for. Only grapes and
 * styles are recorded, so only those are still looked up.
 */
const HOLDS = "(?:have|has|got|contain(?:s|ing)?|includes?)";
const ASKS_WHAT_IT_HOLDS = new RegExp([
  `^\\s*(?:(?:and|so|ok|okay|but|also|hey)[\\s,]+)*(?:does|do|did|has|have)\\s+(?!(?:we|you|i|they)\\b)\\S.*?\\s${HOLDS}\\s+(.+)$`,
  `^\\s*(?:which|what)\\s+(?:wines?|reds?|whites?|ros[eé]s?)\\s+${HOLDS}\\s+(.+)$`,
  "\\b(?:contain(?:s|ing)?|made\\s+(?:from|of|with|using))\\s+(.+)$", "\\b(?:wines?|reds?|whites?|ros[eé]s?)\\s+(?:that|which)\\s+(?:has|have)\\s+(.+)$",
  "\\b(?:with|has|have)\\s+(.+?)\\s+in(?:\\s+(?:it|them))?\\s*[?.!]*$",
].join("|"), "iu");
/** Stock, places, deliveries and dishes are asked about in the same words. */
const ASKS_ELSE = /\b(?:bottles?|btls?|cases?|stock|left|open(?:ed)?|sealed|been|arrived?|come|came|cellars?|bars?|racks?|bins?|shelf|shelves|fridge|cooler|room|storage|kitchen|goes?|pairs?|pairing|match(?:es)?|dish|menu|guests?)\b/iu;

export function asksWhatAWineContains(said: string): boolean {
  if (ASKS_ELSE.test(said)) return false;
  const held = ASKS_WHAT_IT_HOLDS.exec(said)?.slice(1).find((words) => words !== undefined);
  if (held === undefined) return false;
  const { terms, ignored, unclear } = parseQuery(held, new Set(), () => false);
  return terms.length === 0 || ignored.length + unclear.length > 0 || terms.some(({ kind }) => kind !== "grape" && kind !== "fact");
}

/** "Is there milk in Hill Red?", for when no place here has that name. */
export const asksWhatIsInIt = (said: string) => /\bin\s+(?!stock\b|total\b|all\b)\S/iu.test(said) && !ASKS_ELSE.test(said);

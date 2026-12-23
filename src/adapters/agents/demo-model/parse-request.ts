import { parseLookup, type LookupRequest } from "./lookups/parse-lookup";
import { parseGuidedIntent, type GuidedIntent } from "./parse-intent";
import { COUNT_VERB } from "./said-words";
import type { Asked } from "./said/settle";
import { readCount, readDelivery } from "./said/statement";
import { nameWordsIn } from "./said/unused";
import { isVarianceQuestion } from "./variance";
import { parseWineQuestion, speaksFirst } from "./wine-finder/parse-wine-question";

export type GuidedRequest = { kind: "variance" } | { kind: "receive_unnamed" } | { kind: "asked"; asked: Asked } | LookupRequest | GuidedIntent;

const LEAD = "^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually|no|sorry)[\\s,]+)*";
/** "I counted 4 bottles short" says how many are missing. "4 bottles of Short Hill" doesn't. */
const COUNTED_SHORT = new RegExp(`${COUNT_VERB}\\s+-?\\d+(?:\\.\\d+)?\\s*(?:(?:sealed\\s+)?(?:bottles?|btls?|cans?|kegs?|cases?|packages?|ml)\\s+)?(?:too\\s+(?:few|many)|short|missing)\\b`, "i");
/** What is left is a question about stock, even for a wine called "Special Delivery". */
const HOW_MANY_LEFT = new RegExp(`${LEAD}how\\s+(?:many|much)\\b(?!.*\\bdid\\b).*\\b(?:left|remain(?:s|ing)?|in\\s+stock|on\\s+hand)\\b`, "i");
/** What is in stock now, whatever the wine is called. What "came in" is a delivery. */
const IN_STOCK = new RegExp(`${LEAD}(?:how\\s+(?:many|much)\\b(?!\\s+(?:deliver|shipment|receipt|arrival)).*\\b(?:do|have)\\s+(?:we|i)\\s+(?:have|got)\\b(?!\\s+(?:received|delivered|arrive))|(?!.*\\b(?:came|come|arrived?|received|delivered|happened)\\b).*\\b(?:in\\s+stock|stock\\s+(?:of|for))\\b)`, "i");
const FROM_DELIVERY = /\s+(?:from|after|since|of)\s+(?:(?:the|our|my|this|that|last|latest|recent)\s+)*(?:deliver(?:y|ies)|shipments?|receipts?)\s*[?.!]*\s*$/i;

/** What one message asks for, read on its own. */
export function parseRequest(text: string): GuidedRequest {
  // A count said outright is a count, whatever the wine is called: "I counted 4 bottles of History".
  const count = readCount(text);
  if (count && count !== "unclear" && !COUNTED_SHORT.test(text)) return { kind: "asked", asked: { statement: count } };
  const wine = speaksFirst(text) ? parseWineQuestion(text) : null;
  if (wine) return wine;
  if (isVarianceQuestion(text)) return { kind: "variance" };
  if (HOW_MANY_LEFT.test(text) || IN_STOCK.test(text)) return parseGuidedIntent(text.replace(FROM_DELIVERY, ""));
  const delivery = readDelivery(text);
  if (delivery) return nameWordsIn(delivery.tokens).length === 0 ? { kind: "receive_unnamed" } : { kind: "asked", asked: { statement: delivery } };
  return parseLookup(text) ?? parseGuidedIntent(text);
}

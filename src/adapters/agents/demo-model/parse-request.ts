import { parseLookup, type LookupRequest } from "./lookups/parse-lookup";
import { COUNT_VERB, parseGuidedIntent, type GuidedIntent } from "./parse-intent";
import { parseReceivingIntent, type ReceivingIntentDraft } from "./receiving/receiving-handler";
import { ungroupNumbers } from "./receiving/said-amount";
import { namesNothing } from "./receiving/same-name";
import { isVarianceQuestion } from "./variance";
import { parseWineQuestion, speaksFirst } from "./wine-finder/parse-wine-question";

export type GuidedRequest = { kind: "variance" } | { kind: "receive_unnamed" } | ReceivingIntentDraft | LookupRequest | GuidedIntent;

const LEAD = "^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually|no|sorry)[\\s,]+)*";
/** A count said outright is a count, whatever the wine is called: "I counted 4 bottles of History". */
const COUNTS = new RegExp(`${LEAD}(?:(?:i|we)(?:['’]ve)?\\s+)?(?:(?:have|just|only|also)\\s+)*${COUNT_VERB}\\s+-?\\d`, "i");
/** "I counted 4 bottles short" says how many are missing. "4 bottles of Short Hill" doesn't. */
const COUNTED_SHORT = new RegExp(`${COUNT_VERB}\\s+-?\\d+(?:\\.\\d+)?\\s*(?:(?:sealed\\s+)?(?:bottles?|btls?|cans?|kegs?|cases?|packages?|ml)\\s+)?(?:too\\s+(?:few|many)|short|missing)\\b`, "i");
/** What is left is a question about stock, even for a wine called "Special Delivery". */
const HOW_MANY_LEFT = new RegExp(`${LEAD}how\\s+(?:many|much)\\b(?!.*\\bdid\\b).*\\b(?:left|remain(?:s|ing)?|in\\s+stock|on\\s+hand)\\b`, "i");
/** What is in stock now, whatever the wine is called. What "came in" is a delivery. */
const IN_STOCK = new RegExp(`${LEAD}(?:how\\s+(?:many|much)\\b(?!\\s+(?:deliver|shipment|receipt|arrival)).*\\b(?:do|have)\\s+(?:we|i)\\s+(?:have|got)\\b(?!\\s+(?:received|delivered|arrive))|(?!.*\\b(?:came|come|arrived?|received|delivered|happened)\\b).*\\b(?:in\\s+stock|stock\\s+(?:of|for))\\b)`, "i");
/** A delivery said with an amount and no wine: "I received 12 bottles", "just received 6 of the 2019". */
const NO_WINE = /^(?:(?:the|a|an|of|this|that|these|those|it|them|one|ones|more|in\s+(?:all|total)|today|wines?|bottles?|btls?|cases?|cans?|kegs?|packages?|boxes)\b[\s,.]*)*$/i;
const RECEIVED_NUMBER = new RegExp(`${LEAD}(?:(?:i|we)(?:['’]ve)?\\s+)?(?:(?:have|just|only)\\s+)*receive[ds]?\\s+\\d+(?:\\.\\d+)?\\s*[.!]*\\s*$`, "i");
const FROM_DELIVERY = /\s+(?:from|after|since|of)\s+(?:(?:the|our|my|this|that|last|latest|recent)\s+)*(?:deliver(?:y|ies)|shipments?|receipts?)\s*[?.!]*\s*$/i;

/** What one message asks for, read on its own. */
export function parseRequest(text: string): GuidedRequest {
  if (COUNTS.test(text) && !COUNTED_SHORT.test(text)) return parseGuidedIntent(text);
  const wine = speaksFirst(text) ? parseWineQuestion(text) : null;
  if (wine) return wine;
  if (isVarianceQuestion(text)) return { kind: "variance" };
  if (HOW_MANY_LEFT.test(text) || IN_STOCK.test(text)) return parseGuidedIntent(text.replace(FROM_DELIVERY, ""));
  const receipt = parseReceivingIntent(text);
  if (RECEIVED_NUMBER.test(ungroupNumbers(text)) || (receipt && !receipt.refusal && (NO_WINE.test(receipt.wineQuery) || namesNothing(receipt.wineQuery)))) return { kind: "receive_unnamed" };
  return receipt ?? parseLookup(text) ?? parseGuidedIntent(text);
}

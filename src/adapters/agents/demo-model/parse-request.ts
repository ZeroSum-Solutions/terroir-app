import { parseLookup, type LookupRequest } from "./lookups/parse-lookup";
import { parseGuidedIntent, type GuidedIntent } from "./parse-intent";
import { parseReceivingIntent, type ReceivingIntentDraft } from "./receiving/receiving-handler";
import { isVarianceQuestion } from "./variance";

export type GuidedRequest = { kind: "variance" } | ReceivingIntentDraft | LookupRequest | GuidedIntent;

const LEAD = "^\\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually|no|sorry)[\\s,]+)*";
/** A count said outright is a count, whatever the wine is called: "I counted 4 bottles of History". */
const COUNTS = new RegExp(`${LEAD}(?:(?:i|we)\\s+(?:have\\s+)?)?(?:counted|exact\\s+count|count(?:\\s+as)?)\\s+-?\\d`, "i");
/** What is left is a question about stock, even for a wine called "Special Delivery". */
const HOW_MANY_LEFT = new RegExp(`${LEAD}how\\s+(?:many|much)\\b(?!.*\\bdid\\b).*\\b(?:left|remain(?:s|ing)?|in\\s+stock|on\\s+hand)\\b`, "i");
const FROM_DELIVERY = /\s+(?:from|after|since|of)\s+(?:(?:the|our|my|this|that|last|latest|recent)\s+)*(?:deliver(?:y|ies)|shipments?|receipts?)\s*[?.!]*\s*$/i;

/** What one message asks for, read on its own. */
export function parseRequest(text: string): GuidedRequest {
  if (COUNTS.test(text)) return parseGuidedIntent(text);
  if (isVarianceQuestion(text)) return { kind: "variance" };
  if (HOW_MANY_LEFT.test(text)) return parseGuidedIntent(text.replace(FROM_DELIVERY, ""));
  return parseReceivingIntent(text) ?? parseLookup(text) ?? parseGuidedIntent(text);
}

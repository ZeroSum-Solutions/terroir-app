import { parseLookup, type LookupRequest } from "./lookups/parse-lookup";
import { parseGuidedIntent, type GuidedIntent } from "./parse-intent";
import { parseReceivingIntent, type ReceivingIntentDraft } from "./receiving/receiving-handler";
import { isVarianceQuestion } from "./variance";

export type GuidedRequest = { kind: "variance" } | ReceivingIntentDraft | LookupRequest | GuidedIntent;

/** What one message asks for, read on its own. */
export function parseRequest(text: string): GuidedRequest {
  if (isVarianceQuestion(text)) return { kind: "variance" };
  return parseReceivingIntent(text) ?? parseLookup(text) ?? parseGuidedIntent(text);
}

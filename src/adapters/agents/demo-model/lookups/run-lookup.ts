import type { ZodType } from "zod";

import { AUTHORIZATION_REFUSALS } from "@/domains/agents/conversation/tool-outcome";
import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { readCurrentTurn } from "../current-turn";

export const MAX_LOOKUP_REPLY_CHARS = 6000;

export const say = (text: string): ModelStep => ({ kind: "say", text });

/** The sentence for a lookup this person isn't given. */
export const notAssigned = (what: string) => `Looking up wines is not assigned to you here, so ${what} can’t be shown. Ask the restaurant’s owner if you need it.`;

/** Every way the records can say no to this person. Asking again changes none of them. */
export const isAuthorizationRefusal = (code: string) => Object.hasOwn(AUTHORIZATION_REFUSALS, code);
export const notForYou = (what: string) => `Looking up ${what} could not be completed for you here. Ask the restaurant’s owner if you need it.`;

export const isOffered = (input: ModelInput, tool: string) => input.tools.some((spec) => spec.name === tool);

/** One read, then one answer from what it returned. A refusal or a failure is said as one, never as an empty result. */
export function runLookup<T>(input: ModelInput, lookup: {
  tool: string; callId: string; data: ZodType<T>; toolInput: Record<string, unknown>;
  /** Plural, as it reads after "Your account can’t look up": "deliveries". */
  what: string;
  answer(output: T, truncated: boolean): string;
}): ModelStep {
  const read = readCurrentTurn(input.messages, lookup.tool, lookup.data);
  if (read.status === "none") {
    if (!isOffered(input, lookup.tool)) return say(notAssigned(lookup.what));
    return { kind: "tool", callId: lookup.callId, name: lookup.tool, input: lookup.toolInput };
  }
  if (read.status === "ok") return say(lookup.answer(read.output, read.truncated));
  if (read.status === "refused" && read.code === "forbidden") return say(`Your account can’t look up ${lookup.what} here. Ask the restaurant’s owner if you need it.`);
  if (read.status === "refused" && isAuthorizationRefusal(read.code)) return say(notForYou(lookup.what));
  return say(`${lookup.what.charAt(0).toUpperCase()}${lookup.what.slice(1)} couldn’t be read just now. Ask again in a moment.`);
}

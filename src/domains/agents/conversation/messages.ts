import { COUNT_PROPOSAL_KIND, proposalFailureMessage } from "../proposal";
import { TURN_STOPPED_TEXT } from "./conversation-state";
import { QUESTION_REFUSED_TEXT } from "../question-gate/refusal";
import type { TurnFailure, TurnRefusal, TurnResult } from "./ports";
import { ACCEPTED_NOTICE, SIMPLER_NOTICE, readNotice, withNotice } from "./read-labels";

const REFUSALS: Partial<Record<TurnRefusal, string>> = {
  question_not_taken: QUESTION_REFUSED_TEXT,
  capability_missing: "Receiving is not assigned to you here, so a delivery can’t be prepared.",
  intent_invalid: "That didn’t fit a delivery or a count, so nothing was prepared.",
  intent_identity_supplied: "That couldn’t be prepared. Ask again.",
  intent_ids_not_looked_up: "That wine wasn’t looked up for this message, so nothing was prepared. Ask again.",
  scope_mismatch: "That was for another venue, so nothing was prepared.",
};

/**
 * The sentences for a refused exact count. They speak of counting, never of
 * receiving; a refusal not listed here falls back to the shared text above.
 */
const COUNT_REFUSALS: Partial<Record<TurnRefusal, string>> = {
  intent_invalid: "That didn’t fit a count, so nothing was prepared.",
  intent_ids_not_looked_up: "That bottle wasn’t looked up for this message, so no count was prepared. Ask again.",
};

/** The capability a count lacks, named by what it lets a person do. */
const COUNT_CAPABILITY_NAMES: Readonly<Record<string, string>> = {
  can_count: "Counting",
  can_view_catalog: "Looking up wines",
};

/** Names exactly the missing count capabilities; an unknown or absent list gets a sentence that names none. */
function countCapabilityMessage(missing: readonly string[] | undefined): string {
  const names = (missing ?? []).map((capability) => COUNT_CAPABILITY_NAMES[capability]);
  if (names.length === 0 || names.some((name) => name === undefined)) return "Something a count needs is not assigned to you here, so no count was prepared.";
  const subject = names.length === 1 ? `${names[0]} is` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!.toLowerCase()} are`;
  return `${subject} not assigned to you here, so no count was prepared.`;
}

function refusalMessage(result: Extract<TurnResult, { kind: "refused" }>): string {
  if (result.proposalKind === COUNT_PROPOSAL_KIND) {
    if (result.reason === "capability_missing") return countCapabilityMessage(result.missingCapabilities);
    const count = COUNT_REFUSALS[result.reason];
    if (count) return count;
  }
  return REFUSALS[result.reason] ?? proposalFailureMessage(result.reason);
}

const FAILURES: Record<TurnFailure, string> = {
  tool_call_limit: "That needs too many lookups for one message. Ask about one wine or place.",
  step_limit: "That couldn’t be finished. Ask about one wine or place.",
  invalid_step: "That couldn’t be finished. Nothing was changed.",
  unknown_tool: "That couldn’t be finished. Nothing was changed.",
  tool_error: "A lookup failed, so that couldn’t be finished. Nothing was changed.",
  model_unavailable: "Ask Terroir isn’t available right now. Send the same message again in a moment.",
  proposal_unavailable: "That couldn’t be prepared right now. Send the same message again in a moment.",
  stopped: TURN_STOPPED_TEXT,
  timed_out: "That took too long, so it was stopped. Nothing was prepared or changed. Ask again, or ask about one wine or place.",
  context_invalid: "Ask Terroir isn’t available right now. Send the same message again in a moment.",
  tools_unavailable: "Ask Terroir isn’t available right now. Send the same message again in a moment.",
};

/**
 * The plain sentence a person sees for a turn result. An answer ends with the
 * fixed text its reads earned (see read-labels.ts), after the model's words. When
 * the simpler assistant stood in, an answer or a proposal ends by saying so.
 */
export function turnResultMessage(result: TurnResult): string {
  switch (result.kind) {
    case "answer":
      return withNotice(result.text, [readNotice(result), result.simpler ? SIMPLER_NOTICE : null, result.accepted ? ACCEPTED_NOTICE : null].filter(Boolean).join(" ") || null);
    case "proposal":
      return withNotice(result.text, [result.simpler ? SIMPLER_NOTICE : null, result.accepted ? ACCEPTED_NOTICE : null].filter(Boolean).join(" ") || null);
    case "refused":
      return refusalMessage(result);
    case "failed":
      return FAILURES[result.reason];
  }
}

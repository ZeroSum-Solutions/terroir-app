import { COUNT_PROPOSAL_KIND, proposalFailureMessage } from "../proposal";
import type { TurnFailure, TurnRefusal, TurnResult } from "./ports";
import { readNotice, withNotice } from "./read-labels";

const REFUSALS: Partial<Record<TurnRefusal, string>> = {
  capability_missing: "Receiving is not assigned to you here, so I cannot propose it.",
  intent_invalid: "I can only propose receiving stock, and that request did not fit a receipt.",
  intent_identity_supplied: "I could not prepare that proposal. Ask again.",
  intent_ids_not_looked_up: "I can only propose a wine I looked up for this message, so I did not make that proposal. Ask again.",
  scope_mismatch: "That proposal pointed at another venue, so I did not make it.",
};

/**
 * The sentences for a refused exact count. They speak of counting, never of
 * receiving; a refusal not listed here falls back to the shared text above.
 */
const COUNT_REFUSALS: Partial<Record<TurnRefusal, string>> = {
  intent_invalid: "I can only propose an exact count of items I looked up, and that request did not fit a count.",
  intent_ids_not_looked_up: "I can only count an item I looked up for this message, so I did not make that proposal. Ask again.",
};

/** The capability a count lacks, named by what it lets a person do. */
const COUNT_CAPABILITY_NAMES: Readonly<Record<string, string>> = {
  can_count: "Counting",
  can_view_catalog: "Viewing the catalog",
};

/** Names exactly the missing count capabilities; an unknown or absent list gets a sentence that names none. */
function countCapabilityMessage(missing: readonly string[] | undefined): string {
  const names = (missing ?? []).map((capability) => COUNT_CAPABILITY_NAMES[capability]);
  if (names.length === 0 || names.some((name) => name === undefined)) return "A permission a count needs is not assigned to you here, so I cannot propose a count.";
  const subject = names.length === 1 ? `${names[0]} is` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!.toLowerCase()} are`;
  return `${subject} not assigned to you here, so I cannot propose a count.`;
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
  tool_call_limit: "I could not finish within the lookups I am allowed for one message. Try a narrower request.",
  step_limit: "I could not finish this request. Try a narrower request.",
  invalid_step: "I could not finish this request. Nothing was changed.",
  unknown_tool: "I could not finish this request. Nothing was changed.",
  tool_error: "I could not finish because a lookup failed. Nothing was changed.",
  model_unavailable: "The assistant is temporarily unavailable. Retry the same message.",
  proposal_unavailable: "Proposals are temporarily unavailable. Retry the same message.",
  context_invalid: "The assistant is temporarily unavailable. Retry the same message.",
  tools_unavailable: "The assistant is temporarily unavailable. Retry the same message.",
};

/**
 * The plain sentence a person sees for a turn result. An answer ends with the
 * fixed text its reads earned (see read-labels.ts), after the model's words.
 */
export function turnResultMessage(result: TurnResult): string {
  switch (result.kind) {
    case "answer":
      return withNotice(result.text, readNotice(result));
    case "proposal":
      return result.text;
    case "refused":
      return refusalMessage(result);
    case "failed":
      return FAILURES[result.reason];
  }
}

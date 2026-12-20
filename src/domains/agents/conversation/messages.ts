import { proposalFailureMessage } from "../proposal";
import type { TurnFailure, TurnRefusal, TurnResult } from "./ports";
import { readNotice, withNotice } from "./read-labels";

const REFUSALS: Partial<Record<TurnRefusal, string>> = {
  capability_missing: "Receiving is not assigned to you here, so I cannot propose it.",
  intent_invalid: "I can only propose receiving stock, and that request did not fit a receipt.",
  intent_identity_supplied: "I could not prepare that proposal. Ask again.",
  intent_ids_not_looked_up: "I can only propose a wine I looked up for this message, so I did not make that proposal. Ask again.",
  scope_mismatch: "That proposal pointed at another venue, so I did not make it.",
};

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
      return REFUSALS[result.reason] ?? proposalFailureMessage(result.reason);
    case "failed":
      return FAILURES[result.reason];
  }
}

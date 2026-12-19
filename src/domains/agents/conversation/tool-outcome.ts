import { ToolRefusal, type ToolRefusalCode } from "../tools/contract";
import type { TurnFailure } from "./ports";

/**
 * How a turn reads a tool call that did not return a result.
 *
 * A registry throws a `ToolRefusal` with a stable code. The turn sorts the code
 * into one of three outcomes, on purpose, so an authorization refusal is never
 * shown to the model, or to the person, as a successful read or as "nothing
 * found":
 *
 * - `refused`: the person may not have this here (no grant, cost hidden, a
 *   record from another venue, a context the tools refuse). The model is told
 *   so in plain words and may carry on with another lookup or say it cannot
 *   answer. It spends a tool call but not the fault budget: it is a true
 *   answer about access, not a fault. The turn result lists every refusal.
 * - `fault` with a code: the model sent input the tool's schema refuses
 *   (`invalid_step`), named a tool the registry does not have
 *   (`unknown_tool`), or the records could not be read right now
 *   (`tool_error`). The code goes back to the model with the fault, so it can
 *   correct its input or try another lookup; a second fault fails the turn.
 * - `fault` without a code: any other error. Its message and cause never reach
 *   the model.
 */

export type ToolCallRefusal = { callId: string; tool: string; code: ToolRefusalCode };

/** The codes that mean "not for this person here". Keys are checked; the type keeps exactly these. */
export const AUTHORIZATION_REFUSALS = {
  forbidden: "This lookup is not assigned to the person here. Say so; never report it as empty.",
  cost_hidden: "Costs are not visible to the person here. Answer without costs and say they are hidden.",
  scope_mismatch: "A record from another venue was refused. Say the lookup could not be completed here.",
  invalid_context: "This lookup cannot run for the person here. Say so; never report it as empty.",
} as const satisfies Partial<Record<ToolRefusalCode, string>>;

type AuthorizationRefusal = keyof typeof AUTHORIZATION_REFUSALS;

/**
 * Every other code, mapped exhaustively: a new `ToolRefusalCode` fails to
 * compile until it is placed here or above, so it can never silently become a
 * generic fault.
 */
const FAULTS: Readonly<Record<Exclude<ToolRefusalCode, AuthorizationRefusal>, TurnFailure>> = {
  unknown_tool: "unknown_tool",
  invalid_input: "invalid_step",
  invalid_output: "tool_error",
  missing_evidence: "tool_error",
  stock_changed: "tool_error",
  unavailable: "tool_error",
};

export type ToolErrorOutcome =
  | { kind: "refused"; code: ToolRefusalCode; message: string }
  | { kind: "fault"; reason: TurnFailure; code?: ToolRefusalCode };

/** Sorts a thrown error from a tool call. Only a known `ToolRefusal` code is ever read. */
export function classifyToolError(error: unknown): ToolErrorOutcome {
  if (!(error instanceof ToolRefusal)) return { kind: "fault", reason: "tool_error" };
  const code = error.code;
  if (Object.hasOwn(AUTHORIZATION_REFUSALS, code)) {
    return { kind: "refused", code, message: AUTHORIZATION_REFUSALS[code as AuthorizationRefusal] };
  }
  return Object.hasOwn(FAULTS, code) ? { kind: "fault", reason: FAULTS[code as keyof typeof FAULTS], code } : { kind: "fault", reason: "tool_error" };
}

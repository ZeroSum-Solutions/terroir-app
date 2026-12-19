import type { ProposalErrorCode, ProposalView } from "../proposal";
import type { ProposalWriter } from "../ports";

/**
 * Shared agent contracts, v1, declared locally.
 *
 * Slice 1 (server-built context, model port) and slice 2 (read tools) own the
 * canonical versions. These are structural copies with the same names, so
 * their objects fit here unchanged; integration replaces them with imports.
 */

export type TurnContext = {
  version: 1;
  actor: { userId: string; memberId: string; role: string; capabilities: string[]; grantRevision: string };
  place: { businessId: string; venueId: string; timezone: string };
  screen: { route: string; entity?: { kind: "bottle" | "wine" | "package" | "delivery" | "count"; id: string } };
  conversation: { id: string; turn: number };
  limits: { maxToolCalls: number; maxRows: number; canSeeCost: boolean };
  policyRevision: string;
};

export type ModelMessage = { role: "user" | "assistant" | "tool"; text: string; callId?: string };

export type ModelToolSpec = { name: string; description: string; inputJsonSchema: unknown };

export type ModelStep =
  | { kind: "say"; text: string }
  | { kind: "tool"; callId: string; name: string; input: unknown }
  | { kind: "propose"; intent: unknown };

export interface TurnModel {
  next(input: { context: TurnContext; messages: ModelMessage[]; tools: ModelToolSpec[] }): Promise<ModelStep>;
}

export type EvidenceRef = { kind: string; id: string; label: string; asOf: string };

export interface TurnTools {
  list(context: TurnContext): ModelToolSpec[];
  run(context: TurnContext, name: string, input: unknown): Promise<{ data: unknown; evidence: EvidenceRef[]; truncated: boolean }>;
}

/** Earlier turns a caller may replay to the model. Tool output is never accepted from outside. */
export type TurnHistoryMessage = { role: "user" | "assistant"; text: string };

export type TurnInput = {
  context: TurnContext;
  message: string;
  history: readonly TurnHistoryMessage[];
  model: TurnModel;
  tools: TurnTools;
  writer: ProposalWriter;
};

/** Why a turn asked for something it may not have. Nothing was written. */
export type TurnRefusal =
  | "capability_missing"
  | "intent_invalid"
  | "intent_identity_supplied"
  | "scope_mismatch"
  | ProposalErrorCode;

/** Why a turn stopped without an answer. Nothing was written. */
export type TurnFailure =
  | "tool_call_limit"
  | "step_limit"
  | "invalid_step"
  | "unknown_tool"
  | "tool_error"
  | "model_unavailable"
  | "proposal_unavailable"
  | "context_invalid"
  | "tools_unavailable";

export type TurnResult =
  | { kind: "answer"; text: string; evidence: EvidenceRef[]; evidenceTrimmed: boolean }
  | { kind: "proposal"; proposal: ProposalView; text: string }
  | { kind: "refused"; reason: TurnRefusal }
  | { kind: "failed"; reason: TurnFailure };

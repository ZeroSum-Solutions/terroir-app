import type { AgentContext } from "../context/contract";
import type { ModelMessage, ModelPort, ModelStep, ModelToolSpec } from "../model/port";
import type { COUNT_PROPOSAL_KIND, CountProposalView, CountProposalWriter, ProposalErrorCode, ProposalView } from "../proposal";
import type { ProposalWriter } from "../ports";
import type { EvidenceRef, ToolRegistry } from "../tools/contract";
import type { SayCheckReason } from "./say-check";
import type { ReadState, TurnRead } from "./read-labels";
import type { ToolCallRefusal } from "./tool-outcome";

/**
 * The turn is written against the canonical agent contracts: slice 1's
 * `AgentContext` and `ModelPort`, and slice 2's `ToolRegistry` and
 * `EvidenceRef`. The names below are aliases, kept so turn code reads in its
 * own words; there is no second shape to keep in step.
 */
export type TurnContext = AgentContext;
export type TurnModel = ModelPort & {
  /** What the model did in this turn so far. A model that says nothing is taken as it is. */
  report?(): ModelTurnReport;
};
export type TurnTools = ToolRegistry;
export type { EvidenceRef, ModelMessage, ModelStep, ModelToolSpec };

/** How a model's reply can be unusable: broken, more than one call, a tool it wasn't offered, or a record it was never shown. */
export const MODEL_FAULT_CODES = ["malformed_step", "multiple_tools", "unoffered_tool", "unknown_ref"] as const;
export type ModelFaultCode = (typeof MODEL_FAULT_CODES)[number];

/**
 * Thrown by a model whose reply arrived but can't be used. The turn tells the
 * model once and lets it correct itself; any other error from a model means it
 * could not be reached. Only the code is kept, never what the reply said.
 */
export class ModelStepFault extends Error {
  readonly code: ModelFaultCode;
  constructor(code: ModelFaultCode) {
    super(code);
    this.name = "ModelStepFault";
    this.code = code;
  }
}

/** Why the guided assistant answered a step in the live model's place. */
export const FALLBACK_REASONS = [
  "not_configured", "policy_unavailable", "not_permitted", "spend_refused", "question_too_long", "timeout", "rate_limited", "unavailable", ...MODEL_FAULT_CODES,
] as const;
export type FallbackReason = (typeof FALLBACK_REASONS)[number];

export const MODEL_MODES = ["offline", "guided", "live"] as const;
export type ModelTurnReport = Readonly<{
  mode: (typeof MODEL_MODES)[number];
  /** The configured provider model, or null when none is connected. */
  model: string | null;
  /** Why the live model was first replaced in this turn, or null. */
  fallback: FallbackReason | null;
  /** Whether the latest step came from the simpler, guided assistant standing in for a live one this venue may use. */
  simpler: boolean;
  /** What the turn reserved for provider calls: an estimate, not a bill. */
  costCents: number;
  /** Who wrote the words of the latest step: a provider model (checked in code before the person sees them), the assistant's own code, or a plain sentence about the provider itself (a refusal, an empty or a cut-off answer), which is not a claim about the records. Absent means code. */
  words?: "provider" | "code" | "notice";
  /** The calls whose results the model behind the latest step didn't get in full. The person is told that records were left out. */
  cutCallIds?: readonly string[];
}>;

/** The abort reason of a turn that ran out of time, which tells it apart from a person's Stop. */
export class TurnTimedOut extends Error {
  constructor() {
    super("turn_timed_out");
    this.name = "TurnTimedOut";
  }
}

/** The result of a turn whose signal aborted before anything was sent: it ran out of time, or the person stopped it. */
export function endedTurn(signal: AbortSignal | undefined): Extract<TurnResult, { kind: "failed" }> {
  return { kind: "failed", reason: signal?.reason instanceof TurnTimedOut ? "timed_out" : "stopped" };
}

/**
 * What one successful tool call cited: its leading references the turn kept,
 * how many distinct observations it made, and how many were dropped to share
 * the turn's evidence budget.
 */
export type EvidenceGroup = { callId: string; tool: string; refs: EvidenceRef[]; observed: number; dropped: number; trimmed: boolean };

/** Earlier turns a caller may replay to the model. Tool output is never accepted from outside. */
export type TurnHistoryMessage = { role: "user" | "assistant"; text: string };

export type TurnInput = {
  context: TurnContext;
  message: string;
  history: readonly TurnHistoryMessage[];
  model: TurnModel;
  tools: TurnTools;
  /**
   * The propose-only writer. Its count half is optional: a writer without
   * `proposeCount` cannot record an exact count, and a count turn then fails
   * (`proposal_unavailable`) before any write.
   */
  writer: ProposalWriter & Partial<CountProposalWriter>;
  /** The person's Stop, or the turn's time limit (`TurnTimedOut`). Seen before the proposal write it fails the turn; after it, the outcome stands. */
  signal?: AbortSignal;
};

/** Why a turn asked for something it may not have. Nothing was written. */
export type TurnRefusal =
  /** The live model isn't asked this question (question-gate). No model, spend or tool was reached. */
  | "question_not_taken"
  | "capability_missing"
  | "intent_invalid"
  | "intent_identity_supplied"
  | "intent_ids_not_looked_up"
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
  | "stopped"
  | "timed_out"
  | "context_invalid"
  | "tools_unavailable";

export type TurnResult =
  | {
    kind: "answer";
    text: string;
    /** False when no tool call in this turn returned evidence: the text was not checked against any record. */
    grounded: boolean;
    evidence: EvidenceGroup[];
    evidenceTrimmed: boolean;
    /** Tool calls refused for access in this turn, by code. Never an empty read. */
    refusals: ToolCallRefusal[];
    /** Every tool call that ran in this turn, with what it stated it found. `runTurn` always sets it. */
    reads?: TurnRead[];
    /** What the reads add up to (see `ReadState`). `runTurn` always sets it; without it no text is added to the answer. */
    readState?: ReadState;
    /** Set when the model's words failed a code check and the text is a fixed sentence instead (see say-check.ts). */
    replaced?: SayCheckReason;
    /** Set when the simpler, guided assistant answered in the live model's place. The person is told. */
    simpler?: true;
  }
  | { kind: "proposal"; proposal: ProposalView | CountProposalView; text: string; simpler?: true }
  | {
    kind: "refused";
    reason: TurnRefusal;
    /** Set when an exact count was refused, so the sentence speaks of counting. Absent for a receive or an unknown kind. */
    proposalKind?: typeof COUNT_PROPOSAL_KIND;
    /** For a count's `capability_missing`: the grant columns the actor lacks, in `COUNT_CAPABILITIES` order. */
    missingCapabilities?: string[];
  }
  | { kind: "failed"; reason: TurnFailure };

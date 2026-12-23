import type { AgentContext } from "../context/contract";
import type { ModelMessage, ModelPort, ModelStep, ModelToolSpec } from "../model/port";
import type { COUNT_PROPOSAL_KIND, CountProposalView, CountProposalWriter, ProposalErrorCode, ProposalView } from "../proposal";
import type { ProposalWriter } from "../ports";
import type { EvidenceRef, ToolRegistry } from "../tools/contract";
import type { ReadState, TurnRead } from "./read-labels";
import type { ToolCallRefusal } from "./tool-outcome";

/**
 * The turn is written against the canonical agent contracts: slice 1's
 * `AgentContext` and `ModelPort`, and slice 2's `ToolRegistry` and
 * `EvidenceRef`. The names below are aliases, kept so turn code reads in its
 * own words; there is no second shape to keep in step.
 */
export type TurnContext = AgentContext;
export type TurnModel = ModelPort;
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
  /** The person's Stop. Seen before the proposal write it fails the turn (`stopped`); after it, the outcome stands. */
  signal?: AbortSignal;
};

/** Why a turn asked for something it may not have. Nothing was written. */
export type TurnRefusal =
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
  }
  | { kind: "proposal"; proposal: ProposalView | CountProposalView; text: string }
  | {
    kind: "refused";
    reason: TurnRefusal;
    /** Set when an exact count was refused, so the sentence speaks of counting. Absent for a receive or an unknown kind. */
    proposalKind?: typeof COUNT_PROPOSAL_KIND;
    /** For a count's `capability_missing`: the grant columns the actor lacks, in `COUNT_CAPABILITIES` order. */
    missingCapabilities?: string[];
  }
  | { kind: "failed"; reason: TurnFailure };

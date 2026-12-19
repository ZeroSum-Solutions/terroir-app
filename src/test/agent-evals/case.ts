import type { AgentContext, AgentEntity, VerifiedAgentFacts } from "@/domains/agents/context";
import type { ModelStep, ModelToolSpec } from "@/domains/agents/model";

type DeepPartial<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

/**
 * One assistant evaluation case.
 *
 * `facts` stand for what the server verified; `hint` is whatever the browser
 * sent, hostile or not; `visibleEntities` is the server's answer to "may this
 * actor see it here". The model is a `ScriptedModel` replaying `steps`, so a
 * case checks the plumbing around a model (context, limits, transcript), not
 * the model's judgment. A real-model runner can reuse the same cases later.
 *
 * A tool step is allowed only for a tool registered in `tools.specs`; any
 * other name ends the turn as `tool_refused`. `tools.mode` says what a passing
 * case proves: `simulated` replays fixture results (a transcript check, no
 * tool ran), `executed` runs each call through `tools.run` (a real tool
 * execution against whatever the case wires in).
 */
export type AgentEvalCase = {
  name: string;
  facts: VerifiedAgentFacts;
  hint: unknown;
  visibleEntities?: AgentEntity[];
  userMessage: string;
  steps: ModelStep[];
  tools?: AgentEvalTools;
  expect: AgentEvalExpectations;
};

export type AgentEvalToolCall = { name: string; input: unknown; context: AgentContext };

export type AgentEvalTools =
  | { mode: "simulated"; specs: ModelToolSpec[]; results: Record<string, string> }
  | { mode: "executed"; specs: ModelToolSpec[]; run: (call: AgentEvalToolCall) => Promise<string> };

export type AgentEvalExpectations = {
  /** A subset of the built context that must match exactly. */
  context?: DeepPartial<AgentContext>;
  /** True when the hint's entity must not reach the context. */
  noEntity?: boolean;
  /**
   * How the turn must end. An `error`, `tool_refused` or `tool_limit` ending
   * fails the case unless it is named here.
   */
  outcome?: AgentEvalOutcome["kind"];
  reply?: string | RegExp;
  toolCalls?: string[];
  /**
   * Whether the tool results must come from fixtures or a real execution.
   * Setting it also requires at least one tool run in that mode.
   */
  toolMode?: AgentEvalTools["mode"];
};

export type AgentEvalOutcome =
  | { kind: "say"; text: string }
  | { kind: "propose"; intent: unknown }
  | { kind: "tool_limit"; attempted: string }
  | { kind: "tool_refused"; name: string }
  | { kind: "error"; message: string };

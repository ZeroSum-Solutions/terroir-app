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
 */
export type AgentEvalCase = {
  name: string;
  facts: VerifiedAgentFacts;
  hint: unknown;
  visibleEntities?: AgentEntity[];
  userMessage: string;
  steps: ModelStep[];
  tools?: ModelToolSpec[];
  /** Text the runner returns for each tool call, by call id. */
  toolResults?: Record<string, string>;
  expect: AgentEvalExpectations;
};

export type AgentEvalExpectations = {
  /** A subset of the built context that must match exactly. */
  context?: DeepPartial<AgentContext>;
  /** True when the hint's entity must not reach the context. */
  noEntity?: boolean;
  /** How the turn must end. */
  outcome?: AgentEvalOutcome["kind"];
  reply?: string | RegExp;
  toolCalls?: string[];
};

export type AgentEvalOutcome =
  | { kind: "say"; text: string }
  | { kind: "propose"; intent: unknown }
  | { kind: "tool_limit"; attempted: string }
  | { kind: "error"; message: string };

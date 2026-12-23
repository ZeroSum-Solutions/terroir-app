import { z } from "zod";

import type { AgentContext } from "../context/contract";

/**
 * The one seam between the assistant and a language model. A model sees the
 * server-built context, the conversation so far and the tools it may call,
 * and answers with exactly one step. It never receives a client, a key or a
 * capability: tool calls and proposals are carried out by the caller, which
 * checks them against the context first.
 */

export const MODEL_ROLES = ["user", "assistant", "tool"] as const;

export const modelMessageSchema = z.strictObject({
  role: z.enum(MODEL_ROLES),
  text: z.string(),
  callId: z.string().min(1).optional(),
  /**
   * On a stored reply: what the person said right after it that was never
   * answered, or "" where the words are gone. Only the guided model reads it,
   * so that no later answer is joined to a request they had moved on from.
   */
  unanswered: z.array(z.string()).optional(),
});
export type ModelMessage = z.infer<typeof modelMessageSchema>;

export type ModelToolSpec = {
  name: string;
  description: string;
  inputJsonSchema: unknown;
};

export const modelStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("say"), text: z.string() }),
  z.strictObject({ kind: z.literal("tool"), callId: z.string().min(1), name: z.string().min(1), input: z.unknown() }),
  z.strictObject({ kind: z.literal("propose"), intent: z.unknown() }),
]);
export type ModelStep =
  | { kind: "say"; text: string }
  | { kind: "tool"; callId: string; name: string; input: unknown }
  | { kind: "propose"; intent: unknown };

export type ModelInput = {
  context: AgentContext;
  messages: ModelMessage[];
  tools: ModelToolSpec[];
};

export interface ModelPort {
  /** `signal` aborts when the person stops the turn; a model that can cancel its work should then do so. */
  next(input: ModelInput, signal?: AbortSignal): Promise<ModelStep>;
  /** `false` only for a model whose answers never say again what an earlier answer said. Left out, they may. */
  readonly repeatsHistory?: boolean;
}

/** Validates a step a model returned before the caller acts on it. */
export function parseModelStep(value: unknown): ModelStep {
  return modelStepSchema.parse(value) as ModelStep;
}

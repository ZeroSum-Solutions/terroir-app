import { z } from "zod";

import { proposeFromTurn } from "./propose-step";
import type { EvidenceRef, ModelMessage, ModelToolSpec, TurnFailure, TurnInput, TurnResult } from "./ports";

/**
 * One conversation turn: the user's message in, model steps and read-only tool
 * calls in the middle, and one plain answer or at most one receiving proposal
 * out. The assistant never writes stock; a proposal waits for a person.
 *
 * Fail-closed rules:
 * - Every model step is validated. A malformed step, an unknown tool or a tool
 *   error is fed back to the model once as a tool message; the second fault in
 *   the same turn fails the turn.
 * - Every `tool` step counts toward `limits.maxToolCalls` (clamped to a hard
 *   ceiling); one more fails the turn.
 * - A `say` step is an answer, whatever its text says. Only a `propose` step can
 *   reach the writer, and it ends the turn.
 */
export const TOOL_CALL_CEILING = 16;
export const FAULT_BUDGET = 1;
const MAX_TEXT = 8000;

const evidenceSchema = z.object({ kind: z.string().min(1), id: z.string().min(1), label: z.string(), asOf: z.string() });

const modelStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("say"), text: z.string().trim().min(1).max(MAX_TEXT) }),
  z.strictObject({ kind: z.literal("tool"), callId: z.string().min(1).max(128), name: z.string().min(1).max(128), input: z.unknown() }),
  z.strictObject({ kind: z.literal("propose"), intent: z.unknown() }),
]);

const toolOutputSchema = z.object({ data: z.unknown(), evidence: z.array(evidenceSchema).max(200), truncated: z.boolean() });

function capOf(maxToolCalls: number): number {
  if (!Number.isFinite(maxToolCalls) || maxToolCalls < 0) return 0;
  return Math.min(Math.floor(maxToolCalls), TOOL_CALL_CEILING);
}

function toolMessage(callId: string | undefined, body: unknown): ModelMessage {
  const text = JSON.stringify(body) ?? "null";
  return callId === undefined ? { role: "tool", text } : { role: "tool", text, callId };
}

function addEvidence(into: EvidenceRef[], refs: readonly EvidenceRef[]): void {
  for (const ref of refs) {
    if (!into.some((seen) => seen.kind === ref.kind && seen.id === ref.id)) into.push({ ...ref });
  }
}

export async function runTurn(input: TurnInput): Promise<TurnResult> {
  const { context, model, tools, writer } = input;
  const specs: ModelToolSpec[] = tools.list(context);
  const known = new Set(specs.map((spec) => spec.name));
  const cap = capOf(context.limits.maxToolCalls);
  const messages: ModelMessage[] = [...input.history.map(({ role, text }) => ({ role, text })), { role: "user", text: input.message }];
  const evidence: EvidenceRef[] = [];
  let toolCalls = 0;
  let faults = 0;

  /** Feeds one fault back to the model, or fails the turn on the second. */
  const fault = (reason: TurnFailure, callId?: string): TurnResult | null => {
    faults += 1;
    if (faults > FAULT_BUDGET) return { kind: "failed", reason };
    messages.push(toolMessage(callId, { error: reason }));
    return null;
  };

  // Each pass returns, spends a tool call or spends a fault, so this bound is never the binding one.
  for (let pass = 0; pass <= cap + FAULT_BUDGET + 1; pass += 1) {
    let raw: unknown;
    try {
      raw = await model.next({ context, messages: messages.map((message) => ({ ...message })), tools: specs });
    } catch {
      return { kind: "failed", reason: "model_unavailable" };
    }
    const parsed = modelStepSchema.safeParse(raw);
    if (!parsed.success) {
      const stop = fault("invalid_step");
      if (stop) return stop;
      continue;
    }
    const step = parsed.data;
    if (step.kind === "say") return { kind: "answer", text: step.text, evidence };
    if (step.kind === "propose") return proposeFromTurn(context, step.intent, writer);

    if (toolCalls >= cap) return { kind: "failed", reason: "tool_call_limit" };
    toolCalls += 1;
    messages.push({ role: "assistant", text: JSON.stringify({ tool: step.name, input: step.input ?? null }), callId: step.callId });
    if (!known.has(step.name)) {
      const stop = fault("unknown_tool", step.callId);
      if (stop) return stop;
      continue;
    }
    let output: z.infer<typeof toolOutputSchema>;
    try {
      output = toolOutputSchema.parse(await tools.run(context, step.name, step.input));
    } catch {
      const stop = fault("tool_error", step.callId);
      if (stop) return stop;
      continue;
    }
    addEvidence(evidence, output.evidence);
    messages.push(toolMessage(step.callId, { data: output.data ?? null, truncated: output.truncated }));
  }
  return { kind: "failed", reason: "step_limit" };
}

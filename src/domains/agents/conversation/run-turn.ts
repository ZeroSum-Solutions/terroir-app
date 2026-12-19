import { z } from "zod";

import { adapterCopy, snapshotTurnContext } from "./context";
import { proposeFromTurn } from "./propose-step";
import type { EvidenceRef, ModelMessage, ModelToolSpec, TurnFailure, TurnInput, TurnResult } from "./ports";

/**
 * One conversation turn: the user's message in, model steps and read-only tool
 * calls in the middle, and one plain answer or at most one receiving proposal
 * out. The assistant never writes stock; a proposal waits for a person.
 *
 * Fail-closed rules:
 * - The context is validated, canonicalised and frozen once. Scope, identity
 *   and capabilities come from that snapshot for the whole turn; the model and
 *   the tools each get a throwaway copy, so they cannot move the turn's place.
 * - Every model step is validated. A malformed step, an unknown tool, a tool
 *   error or a value that cannot be serialized is fed back to the model once as
 *   a tool message; the second fault of any kind in the same turn fails it.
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

const toolSpecsSchema = z.array(z.object({ name: z.string().min(1).max(128), description: z.string().max(4000), inputJsonSchema: z.unknown() })).max(64);

const toolOutputSchema = z.object({ data: z.unknown(), evidence: z.array(evidenceSchema).max(200), truncated: z.boolean() });

function capOf(maxToolCalls: number): number {
  return Math.min(Math.max(0, Math.floor(maxToolCalls)), TOOL_CALL_CEILING);
}

/** JSON text for the model, or null when the value cannot be serialized (bigint, cycles, functions). */
function serialize(value: unknown): string | null {
  try {
    return JSON.stringify(value) ?? null;
  } catch {
    return null;
  }
}

function addEvidence(into: EvidenceRef[], refs: readonly EvidenceRef[]): void {
  for (const ref of refs) {
    if (!into.some((seen) => seen.kind === ref.kind && seen.id === ref.id)) into.push({ kind: ref.kind, id: ref.id, label: ref.label, asOf: ref.asOf });
  }
}

function listTools(input: TurnInput, context: Parameters<typeof adapterCopy>[0]): ModelToolSpec[] | null {
  try {
    const parsed = toolSpecsSchema.safeParse(input.tools.list(adapterCopy(context)));
    return parsed.success ? (structuredClone(parsed.data) as ModelToolSpec[]) : null;
  } catch {
    return null;
  }
}

export async function runTurn(input: TurnInput): Promise<TurnResult> {
  const context = snapshotTurnContext(input.context);
  if (!context) return { kind: "failed", reason: "context_invalid" };
  const specs = listTools(input, context);
  if (!specs) return { kind: "failed", reason: "tools_unavailable" };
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
    const text = JSON.stringify({ error: reason });
    messages.push(callId === undefined ? { role: "tool", text } : { role: "tool", text, callId });
    return null;
  };

  // Each pass returns, spends a tool call or spends a fault, so this bound is never the binding one.
  for (let pass = 0; pass <= cap + FAULT_BUDGET + 1; pass += 1) {
    let raw: unknown;
    try {
      raw = await input.model.next({ context: adapterCopy(context), messages: messages.map((message) => ({ ...message })), tools: structuredClone(specs) });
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
    if (step.kind === "propose") return proposeFromTurn(context, step.intent, input.writer);

    if (toolCalls >= cap) return { kind: "failed", reason: "tool_call_limit" };
    toolCalls += 1;
    const call = serialize({ tool: step.name, input: step.input ?? null });
    messages.push({ role: "assistant", text: call ?? JSON.stringify({ tool: step.name }), callId: step.callId });
    if (call === null || !known.has(step.name)) {
      const stop = fault(call === null ? "invalid_step" : "unknown_tool", step.callId);
      if (stop) return stop;
      continue;
    }
    let result: { text: string; evidence: EvidenceRef[] } | null = null;
    try {
      const output = toolOutputSchema.parse(await input.tools.run(adapterCopy(context), step.name, step.input));
      const text = serialize({ data: output.data ?? null, truncated: output.truncated });
      if (text !== null) result = { text, evidence: output.evidence };
    } catch {
      result = null;
    }
    if (!result) {
      const stop = fault("tool_error", step.callId);
      if (stop) return stop;
      continue;
    }
    addEvidence(evidence, result.evidence);
    messages.push({ role: "tool", text: result.text, callId: step.callId });
  }
  return { kind: "failed", reason: "step_limit" };
}

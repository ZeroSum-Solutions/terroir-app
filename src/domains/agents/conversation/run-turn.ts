import { z } from "zod";

import { evidenceRefSchema, readOutcomeSchema, type ToolRefusalCode } from "../tools/contract";
import { adapterCopy, snapshotTurnContext } from "./context";
import { TOOL_EVIDENCE_CEILING, evidenceCollector } from "./evidence";
import { jsonSnapshot } from "./json-value";
import { canonicalId } from "./ids";
import { countItemsIn, type OfferedCountItem } from "./propose-count-step";
import { proposeFromTurn, type OfferedPair } from "./propose-step";
import {
  ModelStepFault, endedTurn, type EvidenceRef, type ModelFaultCode, type ModelMessage, type ModelToolSpec, type TurnFailure, type TurnInput, type TurnResult,
} from "./ports";
import { readStateOf, turnRead, wineFactReplies, type ReadLabels, type TurnRead } from "./read-labels";
import { checkSay, sayGrounding } from "./say-check";
import { stoppableWriter, unlessStopped } from "./stop";
import { classifyToolError, type ToolCallRefusal } from "./tool-outcome";

/**
 * One conversation turn: the user's message in, model steps and read-only tool
 * calls in the middle, and one plain answer or at most one proposal (a
 * receive or an exact count) out. The assistant never writes stock; a proposal waits for a person.
 *
 * Fail-closed rules:
 * - The context is validated, canonicalised and frozen once. Scope, identity
 *   and capabilities come from that snapshot for the whole turn; the model and
 *   the tools each get a throwaway copy, so they cannot move the turn's place.
 * - Every model step is read once, shallowly, from its own data properties
 *   inside a guard (a throwing getter or proxy is a malformed step, never an
 *   escape), then validated. A malformed step, an unknown tool, a tool
 *   error or a tool input or output that is not plain JSON data is fed back to
 *   the model once as a tool message; the second fault of any kind in the same
 *   turn fails it. A model adapter reports a reply it could not turn into a step
 *   the same way (`ModelStepFault`); any other error from it means it is unavailable.
 * - Tool input, tool output and a proposal intent are each copied once into a
 *   plain JSON snapshot (`jsonSnapshot`). Validation, the transcript, the tool
 *   call and the writer all use that one snapshot, never the original value.
 *   A missing, undefined or null tool input is `{}` for both the transcript
 *   and the tool, so the tool's own schema decides whether it needs fields.
 *   A snapshot over its node, size or array-length budget is a fault.
 * - Every `tool` step counts toward `limits.maxToolCalls` (clamped to a hard
 *   ceiling); one more fails the turn.
 * - A tool refusal is sorted by its code (`classifyToolError`): an
 *   authorization refusal is told to the model as a refusal and listed in the
 *   answer, never folded into an empty or successful read.
 * - Every evidence reference is checked against the canonical tool contract
 *   (`evidenceRefSchema`, at most `TOOL_EVIDENCE_CEILING` per result), the same
 *   rule the registry enforces; a reference that breaks it is a tool fault.
 * - A `say` step is an answer, whatever its text says. Only a `propose` step can
 *   reach the writer, and it ends the turn. A receive may name only an
 *   (approvalId, packageId) pair a tool returned in this turn, not echoed from
 *   that call's own input; any other pair is refused
 *   (`intent_ids_not_looked_up`) before anything is written. An exact count
 *   may name only items a stock read (`COUNT_BASIS_TOOLS`) cited in this turn,
 *   under the same echo rule.
 * - Grounding: an answer is `grounded` only when at least one tool call in THIS
 *   turn returned evidence. Otherwise it carries `grounded: false`, whatever its
 *   text claims, so a caller can mark it as not checked against the records.
 *   A reply a provider model wrote is checked in code (`say-check.ts`) before it is
 *   kept; the assistant's own words are not.
 * - Reads: an answer lists every tool call that ran (`reads`), with the `read`
 *   its tool stated, and labels them all (`readState`, see read-labels.ts).
 *   A lookup that faulted (the tool threw, or returned a result that is not
 *   valid) is counted in `lookupFaults`, set only when above zero; a malformed
 *   step, bad input or an unknown tool name is not a lookup. None of these
 *   comes from the model's text.
 * - Stop: an aborted `signal` ends the turn as `stopped` before the next model
 *   step, tool call or proposal write, without waiting for a read in flight.
 *   The last look is right before the writer is called, and a writer that sees
 *   the Stop before it sends anything says so (`TurnStopped`). Once a proposal
 *   write is sent it is finished and its outcome is returned. A signal aborted
 *   with `TurnTimedOut` ends the turn the same way, as `timed_out`.
 * - Simpler: a model that says the guided assistant stood in for it on the
 *   deciding step (`report`) marks the answer or proposal `simpler`.
 */
export const TOOL_CALL_CEILING = 16;
export const FAULT_BUDGET = 1;
const MAX_TEXT = 8000;

const modelStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("say"), text: z.string().trim().min(1).max(MAX_TEXT) }),
  z.strictObject({ kind: z.literal("tool"), callId: z.string().min(1).max(128), name: z.string().min(1).max(128), input: z.unknown().optional() }),
  z.strictObject({ kind: z.literal("propose"), intent: z.unknown() }),
]);

const toolSpecsSchema = z.array(z.object({ name: z.string().min(1).max(128), description: z.string().max(4000), inputJsonSchema: z.unknown() })).max(64);

const toolOutputSchema = z.object({ data: z.unknown().refine((value) => value !== undefined), evidence: z.array(evidenceRefSchema).max(TOOL_EVIDENCE_CEILING), truncated: z.boolean(),
  read: readOutcomeSchema.optional() });

/**
 * Every (approvalId, packageId) pair held side by side in one object of a
 * validated tool output, the data the model is shown. Nothing else feeds it.
 * A pair with either id anywhere in the call's own input (`asked`, the input
 * as lower-case JSON text) is skipped: a tool that echoes the model's
 * arguments never turns ids the model chose into ids a tool returned.
 */
function pairsIn(data: unknown, asked: string, into: OfferedPair[]): void {
  if (Array.isArray(data)) {
    for (const item of data) pairsIn(item, asked, into);
    return;
  }
  if (typeof data !== "object" || data === null) return;
  const record = data as Record<string, unknown>;
  if (typeof record.approvalId === "string" && typeof record.packageId === "string") {
    const pair = { approvalId: canonicalId(record.approvalId), packageId: canonicalId(record.packageId) };
    if (!asked.includes(pair.approvalId) && !asked.includes(pair.packageId)) into.push(pair);
  }
  for (const value of Object.values(record)) pairsIn(value, asked, into);
}

function capOf(maxToolCalls: number): number {
  return Math.min(Math.max(0, Math.floor(maxToolCalls)), TOOL_CALL_CEILING);
}

/**
 * The model step's own enumerable data properties, read once inside a guard,
 * or null. An undefined property counts as absent. Accessors, symbol keys, a
 * `__proto__` key and objects that are not plain are refused.
 */
function readStep(raw: unknown): Record<string, unknown> | null {
  try {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const prototype: unknown = Object.getPrototypeOf(raw);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const keys = Reflect.ownKeys(raw);
    if (keys.length > 8) return null;
    const step: Record<string, unknown> = {};
    for (const key of keys) {
      if (typeof key !== "string" || key === "__proto__") return null;
      const descriptor = Reflect.getOwnPropertyDescriptor(raw, key);
      if (!descriptor || !("value" in descriptor)) return null;
      if (descriptor.enumerable && descriptor.value !== undefined) step[key] = descriptor.value;
    }
    return step;
  } catch {
    return null;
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

/** Whether the guided assistant made the model's latest step. A report that can't be read says nothing. */
function simplerFrom(model: TurnInput["model"]): { simpler?: true } {
  try {
    return model.report?.().simpler === true ? { simpler: true } : {};
  } catch {
    return {};
  }
}

/**
 * What the latest step's words are. Only a report that says `provider` is checked
 * as a provider's text; absent means the assistant's own code made them (the guided
 * and offline models report no `words`). A report that can't be read is checked.
 */
function wordsOf(model: TurnInput["model"]): "provider" | "code" | "notice" {
  try {
    return model.report?.().words ?? "code";
  } catch {
    return "provider";
  }
}

/** The reads as the person should hear of them: one the model got only in part counts as cut, though the tool returned all of it. */
function readsAsSeen(reads: readonly TurnRead[], model: TurnInput["model"]): TurnRead[] {
  let cut: ReadonlySet<string>;
  try {
    cut = new Set(model.report?.().cutCallIds ?? []);
  } catch {
    cut = new Set();
  }
  return reads.map((entry) => (cut.has(entry.callId) ? { ...entry, truncated: true } : { ...entry }));
}

export async function runTurn(input: TurnInput): Promise<TurnResult> {
  const context = snapshotTurnContext(input.context);
  if (!context) return { kind: "failed", reason: "context_invalid" };
  const grounding = sayGrounding();
  grounding.addPerson(input.message);
  input.history.filter((entry) => entry.role === "user").forEach((entry) => grounding.addPerson(entry.text));
  const specs = listTools(input, context);
  if (!specs) return { kind: "failed", reason: "tools_unavailable" };
  const known = new Set(specs.map((spec) => spec.name));
  const cap = capOf(context.limits.maxToolCalls);
  const messages: ModelMessage[] = [...input.history.map(({ role, text }) => ({ role, text })), { role: "user", text: input.message }];
  const heardWineFacts = input.model.repeatsHistory !== false && wineFactReplies(input.history).size > 0;
  const evidence = evidenceCollector();
  const refusals: ToolCallRefusal[] = [];
  const offered: OfferedPair[] = [];
  const counted: OfferedCountItem[] = [];
  const reads: TurnRead[] = [];
  let toolCalls = 0;
  let faults = 0;
  let lookupFaults = 0;

  /** Feeds one fault back to the model, or fails the turn on the second. */
  const fault = (reason: TurnFailure, callId?: string, code?: ToolRefusalCode | ModelFaultCode): TurnResult | null => {
    faults += 1;
    if (faults > FAULT_BUDGET) return { kind: "failed", reason };
    const text = JSON.stringify(code === undefined ? { error: reason } : { error: reason, code });
    messages.push(callId === undefined ? { role: "tool", text } : { role: "tool", text, callId });
    return null;
  };

  // Each pass returns, spends a tool call or spends a fault, so this bound is never the binding one.
  for (let pass = 0; pass <= cap + FAULT_BUDGET + 1; pass += 1) {
    let raw: unknown;
    try {
      raw = await unlessStopped(input.signal, () => input.model.next(
        { context: adapterCopy(context), messages: messages.map((message) => ({ ...message })), tools: structuredClone(specs) }, input.signal));
    } catch (error) {
      if (input.signal?.aborted) return endedTurn(input.signal);
      if (!(error instanceof ModelStepFault)) return { kind: "failed", reason: "model_unavailable" };
      const stop = fault(error.code === "unoffered_tool" ? "unknown_tool" : "invalid_step", undefined, error.code);
      if (stop) return stop;
      continue;
    }
    if (input.signal?.aborted) return endedTurn(input.signal);
    const read = readStep(raw);
    const parsed = read ? modelStepSchema.safeParse(read) : null;
    if (!parsed?.success) {
      const stop = fault("invalid_step");
      if (stop) return stop;
      continue;
    }
    const step = parsed.data;
    if (step.kind === "say") {
      const kept = evidence.result();
      const words = wordsOf(input.model);
      const checked = words === "provider" ? checkSay(step.text, grounding) : { text: step.text };
      const answer: Extract<TurnResult, { kind: "answer" }> & ReadLabels = { kind: "answer", text: checked.text, ...(checked.replaced ? { replaced: checked.replaced } : {}), grounded: words !== "notice" && kept.evidence.length > 0,
        ...kept, refusals: refusals.map((entry) => ({ ...entry })), reads: readsAsSeen(reads, input.model),
        readState: readStateOf(reads, refusals.length, lookupFaults), ...(lookupFaults > 0 ? { lookupFaults } : {}), ...(heardWineFacts ? { heardWineFacts } : {}), ...simplerFrom(input.model) };
      return answer;
    }
    if (step.kind === "propose") {
      const intent = jsonSnapshot(step.intent);
      if (!intent) return { kind: "refused", reason: "intent_invalid" };
      const last = stoppableWriter(input.writer, input.signal);
      const proposed = await proposeFromTurn(context, intent.value, last.writer, offered, counted);
      if (last.unsent()) return endedTurn(input.signal);
      return proposed.kind === "proposal" ? { ...proposed, ...simplerFrom(input.model) } : proposed;
    }

    if (toolCalls >= cap) return { kind: "failed", reason: "tool_call_limit" };
    toolCalls += 1;
    // A missing or null input is {}; an input that is not plain JSON data, or is over budget, is a fault.
    const toolInput = jsonSnapshot(step.input ?? {});
    messages.push({ role: "assistant", text: JSON.stringify({ tool: step.name, input: toolInput ? toolInput.value : null }), callId: step.callId });
    if (toolInput === null || !known.has(step.name)) {
      const stop = fault(toolInput === null ? "invalid_step" : "unknown_tool", step.callId);
      if (stop) return stop;
      continue;
    }
    let result: { text: string; evidence: EvidenceRef[]; read: TurnRead } | null = null;
    let returned: unknown;
    try {
      returned = await unlessStopped(input.signal, () => input.tools.run(adapterCopy(context), step.name, structuredClone(toolInput.value)));
    } catch (error) {
      if (input.signal?.aborted) return endedTurn(input.signal);
      const outcome = classifyToolError(error);
      if (outcome.kind === "refused") {
        refusals.push({ callId: step.callId, tool: step.name, code: outcome.code });
        messages.push({ role: "tool", text: JSON.stringify({ refused: outcome.code, note: outcome.message }), callId: step.callId });
        continue;
      }
      // Bad input (invalid_step) and an unknown name (unknown_tool) are the model's faults, not a failed lookup.
      if (outcome.reason === "tool_error") lookupFaults += 1;
      const stop = fault(outcome.reason, step.callId, outcome.code);
      if (stop) return stop;
      continue;
    }
    try {
      const raw = jsonSnapshot(returned);
      const output = raw ? toolOutputSchema.parse(raw.value) : null;
      if (output) {
        result = { text: JSON.stringify({ data: output.data, truncated: output.truncated }), evidence: output.evidence,
          read: turnRead(step.callId, step.name, output) };
        const asked = JSON.stringify(toolInput.value).toLowerCase();
        grounding.addTool(output.data, output.evidence, { canSeeCost: context.limits.canSeeCost });
        pairsIn(output.data, asked, offered);
        countItemsIn(step.name, output.data, asked, counted);
      }
    } catch {
      result = null;
    }
    if (!result) {
      lookupFaults += 1;
      const stop = fault("tool_error", step.callId);
      if (stop) return stop;
      continue;
    }
    evidence.add(step.callId, step.name, result.evidence);
    reads.push(result.read);
    messages.push({ role: "tool", text: result.text, callId: step.callId });
  }
  return { kind: "failed", reason: "step_limit" };
}

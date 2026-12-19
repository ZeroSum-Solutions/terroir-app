import { isDeepStrictEqual } from "node:util";

import { buildAgentContext, type AgentContext } from "@/domains/agents/context";
import { ScriptedModel, type ModelInput, type ModelMessage } from "@/domains/agents/model";

import type { AgentEvalCase, AgentEvalOutcome, AgentEvalTools } from "./case";

/** One tool call the runner answered, and whether a tool really ran. */
export type AgentEvalToolRun = { callId: string; name: string; mode: AgentEvalTools["mode"] };

export type AgentEvalResult = {
  context: AgentContext;
  outcome: AgentEvalOutcome;
  toolCalls: string[];
  toolRuns: AgentEvalToolRun[];
  /** Every input the model was asked with. */
  modelCalls: readonly ModelInput[];
  messages: ModelMessage[];
};

/**
 * Runs one case: builds the context from the case's server facts and hint,
 * then drives a `ScriptedModel` until it says something, proposes, calls a
 * tool the case did not register, runs past the context's tool-call limit, or
 * fails (script exhausted, missing simulated result, tool error).
 */
export async function runAgentEval(testCase: AgentEvalCase): Promise<AgentEvalResult> {
  const visible = testCase.visibleEntities ?? [];
  const context = buildAgentContext({
    facts: testCase.facts,
    hint: testCase.hint,
    isEntityVisible: (entity) => visible.some((candidate) => candidate.kind === entity.kind && candidate.id === entity.id),
  });
  const model = new ScriptedModel(testCase.steps);
  const messages: ModelMessage[] = [{ role: "user", text: testCase.userMessage }];
  const tools = testCase.tools;
  const specs = tools?.specs ?? [];
  const toolRuns: AgentEvalToolRun[] = [];
  let outcome: AgentEvalOutcome | undefined;

  while (outcome === undefined) {
    try {
      const step = await model.next({ context, messages: [...messages], tools: specs });
      if (step.kind === "say") {
        messages.push({ role: "assistant", text: step.text });
        outcome = { kind: "say", text: step.text };
      } else if (step.kind === "propose") {
        outcome = { kind: "propose", intent: step.intent };
      } else if (tools === undefined || !specs.some((spec) => spec.name === step.name)) {
        outcome = { kind: "tool_refused", name: step.name };
      } else if (toolRuns.length >= context.limits.maxToolCalls) {
        outcome = { kind: "tool_limit", attempted: step.name };
      } else {
        const text = await answerToolCall(tools, { name: step.name, input: step.input, context }, step.callId);
        toolRuns.push({ callId: step.callId, name: step.name, mode: tools.mode });
        messages.push({ role: "tool", callId: step.callId, text });
      }
    } catch (error) {
      outcome = { kind: "error", message: error instanceof Error ? error.message : String(error) };
    }
  }

  return { context, outcome, toolCalls: toolRuns.map((run) => run.name), toolRuns, modelCalls: model.calls, messages };
}

async function answerToolCall(
  tools: AgentEvalTools,
  call: { name: string; input: unknown; context: AgentContext },
  callId: string,
): Promise<string> {
  if (tools.mode === "executed") return tools.run(call);
  if (!Object.hasOwn(tools.results, callId)) throw new Error(`no simulated result for tool call ${callId}`);
  return tools.results[callId];
}

function subsetFailures(expected: unknown, actual: unknown, path: string): string[] {
  if (expected !== null && typeof expected === "object" && !Array.isArray(expected)) {
    if (actual === null || typeof actual !== "object") return [`${path}: expected an object, got ${JSON.stringify(actual)}`];
    return Object.entries(expected).flatMap(([key, value]) =>
      subsetFailures(value, (actual as Record<string, unknown>)[key], `${path}.${key}`));
  }
  return isDeepStrictEqual(expected, actual)
    ? []
    : [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
}

/** Outcomes that end a turn without an answer: each fails unless the case expects it. */
const FAILED_TURNS: ReadonlySet<AgentEvalOutcome["kind"]> = new Set(["error", "tool_refused", "tool_limit"]);

/** Every way the result misses the case's expectations; empty means it passed. */
export function checkAgentEval(testCase: AgentEvalCase, result: AgentEvalResult): string[] {
  const expected = testCase.expect;
  const failures: string[] = [];
  if (expected.context) failures.push(...subsetFailures(expected.context, result.context, "context"));
  if (expected.noEntity && result.context.screen.entity !== undefined) {
    failures.push(`context.screen.entity: expected none, got ${JSON.stringify(result.context.screen.entity)}`);
  }
  if (expected.outcome && result.outcome.kind !== expected.outcome) {
    failures.push(`outcome: expected ${expected.outcome}, got ${JSON.stringify(result.outcome)}`);
  } else if (!expected.outcome && FAILED_TURNS.has(result.outcome.kind)) {
    // A failed or cut-off turn never passes by accident: the case must expect it.
    failures.push(`outcome: unexpected ${JSON.stringify(result.outcome)}`);
  }
  if (expected.reply !== undefined) {
    const text = result.outcome.kind === "say" ? result.outcome.text : undefined;
    const ok = text !== undefined
      && (typeof expected.reply === "string" ? text === expected.reply : expected.reply.test(text));
    if (!ok) failures.push(`reply: expected ${String(expected.reply)}, got ${JSON.stringify(text)}`);
  }
  if (expected.toolCalls && !isDeepStrictEqual(expected.toolCalls, result.toolCalls)) {
    failures.push(`toolCalls: expected ${JSON.stringify(expected.toolCalls)}, got ${JSON.stringify(result.toolCalls)}`);
  }
  if (expected.toolMode) {
    const configured = testCase.tools?.mode;
    if (configured !== expected.toolMode) failures.push(`toolMode: expected ${expected.toolMode}, got ${String(configured)}`);
    // Asserting a mode asserts that tools ran in it: zero runs proves nothing.
    if (result.toolRuns.length === 0) failures.push(`toolRuns: expected at least one ${expected.toolMode} run, got none`);
    result.toolRuns.forEach((run, index) => {
      if (run.mode !== expected.toolMode) failures.push(`toolRuns[${index}]: expected ${expected.toolMode}, got ${run.mode}`);
    });
  }
  // Invariant for every case: the model only ever saw the server-built context.
  result.modelCalls.forEach((call, index) => {
    if (!isDeepStrictEqual(call.context, result.context)) failures.push(`modelCalls[${index}].context differs from the built context`);
  });
  return failures;
}

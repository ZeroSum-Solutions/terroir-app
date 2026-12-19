import { isDeepStrictEqual } from "node:util";

import { buildAgentContext, type AgentContext } from "@/domains/agents/context";
import { ScriptedModel, type ModelInput, type ModelMessage } from "@/domains/agents/model";

import type { AgentEvalCase, AgentEvalOutcome } from "./case";

export type AgentEvalResult = {
  context: AgentContext;
  outcome: AgentEvalOutcome;
  toolCalls: string[];
  /** Every input the model was asked with. */
  modelCalls: readonly ModelInput[];
  messages: ModelMessage[];
};

/**
 * Runs one case: builds the context from the case's server facts and hint,
 * then drives a `ScriptedModel` until it says something, proposes, runs past
 * the context's tool-call limit, or runs out of script.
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
  const toolCalls: string[] = [];
  let outcome: AgentEvalOutcome | undefined;

  while (outcome === undefined) {
    let step;
    try {
      step = await model.next({ context, messages: [...messages], tools: testCase.tools ?? [] });
    } catch (error) {
      outcome = { kind: "error", message: error instanceof Error ? error.message : String(error) };
      break;
    }
    if (step.kind === "say") {
      messages.push({ role: "assistant", text: step.text });
      outcome = { kind: "say", text: step.text };
    } else if (step.kind === "propose") {
      outcome = { kind: "propose", intent: step.intent };
    } else if (toolCalls.length >= context.limits.maxToolCalls) {
      outcome = { kind: "tool_limit", attempted: step.name };
    } else {
      toolCalls.push(step.name);
      messages.push({ role: "tool", callId: step.callId, text: testCase.toolResults?.[step.callId] ?? "" });
    }
  }

  return { context, outcome, toolCalls, modelCalls: model.calls, messages };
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
  // Invariant for every case: the model only ever saw the server-built context.
  result.modelCalls.forEach((call, index) => {
    if (!isDeepStrictEqual(call.context, result.context)) failures.push(`modelCalls[${index}].context differs from the built context`);
  });
  return failures;
}

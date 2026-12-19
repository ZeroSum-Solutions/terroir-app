import { describe, expect, it } from "vitest";

import type { AgentEvalCase } from "./case";
import { CONTEXT_CASES } from "./context.cases";
import { staffFacts } from "./fixtures";
import { checkAgentEval, runAgentEval } from "./runner";

describe("agent evals: context", () => {
  it.each(CONTEXT_CASES.map((testCase) => [testCase.name, testCase] as const))("%s", async (_name, testCase) => {
    const result = await runAgentEval(testCase);
    expect(checkAgentEval(testCase, result)).toEqual([]);
    expect(result.modelCalls.length).toBe(testCase.steps.length);
  });
});

describe("agent eval runner", () => {
  const base: Omit<AgentEvalCase, "steps" | "expect"> = {
    name: "runner", facts: staffFacts(), hint: { route: "/pilot" }, userMessage: "Count the shelf.",
  };

  it("stops a turn that runs past the context's tool-call limit", async () => {
    const facts = staffFacts();
    const steps = Array.from({ length: 10 }, (_, index) =>
      ({ kind: "tool" as const, callId: `call-${index}`, name: "stock.list", input: {} }));
    const testCase: AgentEvalCase = { ...base, facts, steps, expect: { outcome: "tool_limit" } };
    const result = await runAgentEval(testCase);
    expect(result.outcome).toEqual({ kind: "tool_limit", attempted: "stock.list" });
    expect(result.toolCalls).toHaveLength(result.context.limits.maxToolCalls);
    expect(checkAgentEval(testCase, result)).toEqual([]);
  });

  it("reports a script that runs out as an error outcome", async () => {
    const testCase: AgentEvalCase = { ...base, steps: [], expect: { outcome: "say" } };
    const result = await runAgentEval(testCase);
    expect(result.outcome.kind).toBe("error");
    expect(checkAgentEval(testCase, result)).toEqual([expect.stringContaining("outcome: expected say")]);
  });

  it("passes tool results back with their call id and ends on a proposal", async () => {
    const testCase: AgentEvalCase = {
      ...base,
      steps: [
        { kind: "tool", callId: "call-1", name: "catalog.find", input: { text: "synthetic red" } },
        { kind: "propose", intent: { kind: "receive", packageCount: "6" } },
      ],
      toolResults: { "call-1": "[]" },
      expect: { outcome: "propose", toolCalls: ["catalog.find"] },
    };
    const result = await runAgentEval(testCase);
    expect(result.modelCalls[1].messages.at(-1)).toEqual({ role: "tool", callId: "call-1", text: "[]" });
    expect(checkAgentEval(testCase, result)).toEqual([]);
  });

  it("names each missed expectation", async () => {
    const testCase: AgentEvalCase = {
      ...base,
      steps: [{ kind: "say", text: "Hello." }],
      expect: { context: { place: { venueId: "another" } }, reply: /bye/, toolCalls: ["x"] },
    };
    const failures = checkAgentEval(testCase, await runAgentEval(testCase));
    expect(failures).toHaveLength(3);
    expect(failures[0]).toMatch(/^context\.place\.venueId/);
  });
});

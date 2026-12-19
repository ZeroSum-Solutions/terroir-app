import { describe, expect, it, vi } from "vitest";

import type { AgentEvalCase, AgentEvalToolCall } from "./case";
import { CONTEXT_CASES } from "./context.cases";
import { CATALOG_FIND, STOCK_LIST, staffFacts } from "./fixtures";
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
    const steps = Array.from({ length: 10 }, (_, index) =>
      ({ kind: "tool" as const, callId: `call-${index}`, name: "stock.list", input: {} }));
    const results = Object.fromEntries(steps.map((step) => [step.callId, "[]"]));
    const testCase: AgentEvalCase = {
      ...base, steps, tools: { mode: "simulated", specs: [STOCK_LIST], results }, expect: { outcome: "tool_limit" },
    };
    const result = await runAgentEval(testCase);
    expect(result.outcome).toEqual({ kind: "tool_limit", attempted: "stock.list" });
    expect(result.toolCalls).toHaveLength(result.context.limits.maxToolCalls);
    expect(checkAgentEval(testCase, result)).toEqual([]);
  });

  it("fails a case that ends in an error it did not expect", async () => {
    const testCase: AgentEvalCase = { ...base, steps: [], expect: {} };
    const result = await runAgentEval(testCase);
    expect(result.outcome.kind).toBe("error");
    expect(checkAgentEval(testCase, result)).toEqual([expect.stringContaining("outcome: unexpected")]);
    expect(checkAgentEval({ ...testCase, expect: { outcome: "error" } }, result)).toEqual([]);
  });

  it("refuses a tool step for a tool the case did not register", async () => {
    const steps = [
      { kind: "tool" as const, callId: "call-1", name: "stock.adjust", input: {} },
      { kind: "say" as const, text: "Done." },
    ];
    for (const tools of [undefined, { mode: "simulated" as const, specs: [STOCK_LIST], results: { "call-1": "ok" } }]) {
      const testCase: AgentEvalCase = { ...base, steps, tools, expect: { reply: "Done." } };
      const result = await runAgentEval(testCase);
      expect(result.outcome).toEqual({ kind: "tool_refused", name: "stock.adjust" });
      expect(result.toolCalls).toEqual([]);
      expect(result.modelCalls).toHaveLength(1);
      expect(checkAgentEval(testCase, result)).toEqual(expect.arrayContaining([expect.stringContaining("outcome: unexpected")]));
    }
  });

  it("errors when a simulated tool call has no scripted result", async () => {
    const testCase: AgentEvalCase = {
      ...base,
      steps: [{ kind: "tool", callId: "call-9", name: "stock.list", input: {} }, { kind: "say", text: "Done." }],
      tools: { mode: "simulated", specs: [STOCK_LIST], results: {} },
      expect: { outcome: "say" },
    };
    const result = await runAgentEval(testCase);
    expect(result.outcome).toEqual({ kind: "error", message: "no simulated result for tool call call-9" });
    expect(checkAgentEval(testCase, result)).toEqual([expect.stringContaining("outcome: expected say")]);
  });

  it("passes simulated tool results back with their call id and ends on a proposal", async () => {
    const testCase: AgentEvalCase = {
      ...base,
      steps: [
        { kind: "tool", callId: "call-1", name: "catalog.find", input: { text: "synthetic red" } },
        { kind: "propose", intent: { kind: "receive", packageCount: "6" } },
      ],
      tools: { mode: "simulated", specs: [CATALOG_FIND], results: { "call-1": "[]" } },
      expect: { outcome: "propose", toolCalls: ["catalog.find"], toolMode: "simulated" },
    };
    const result = await runAgentEval(testCase);
    expect(result.modelCalls[1].messages.at(-1)).toEqual({ role: "tool", callId: "call-1", text: "[]" });
    expect(result.modelCalls[0].tools).toEqual([CATALOG_FIND]);
    expect(result.toolRuns).toEqual([{ callId: "call-1", name: "catalog.find", mode: "simulated" }]);
    expect(checkAgentEval(testCase, result)).toEqual([]);
  });

  it("runs an executed tool with the built context and records the run as executed", async () => {
    const seen: AgentEvalToolCall[] = [];
    const testCase: AgentEvalCase = {
      ...base,
      steps: [
        { kind: "tool", callId: "call-1", name: "catalog.find", input: { text: "synthetic red" } },
        { kind: "say", text: "Nothing matches." },
      ],
      tools: { mode: "executed", specs: [CATALOG_FIND], run: async (call) => { seen.push(call); return "[]"; } },
      expect: { outcome: "say", toolMode: "executed" },
    };
    const result = await runAgentEval(testCase);
    expect(seen).toEqual([{ name: "catalog.find", input: { text: "synthetic red" }, context: result.context }]);
    expect(result.toolRuns).toEqual([{ callId: "call-1", name: "catalog.find", mode: "executed" }]);
    expect(checkAgentEval(testCase, result)).toEqual([]);
    // A case that claims a real execution fails when the tools were only simulated.
    expect(checkAgentEval({ ...testCase, expect: { toolMode: "simulated" } }, result)).toEqual([
      "toolMode: expected simulated, got executed",
      "toolRuns[0]: expected simulated, got executed",
    ]);
  });

  it("fails a case that asserts executed tools when no tool ran", async () => {
    const run = vi.fn(async () => "[]");
    const testCase: AgentEvalCase = {
      ...base,
      steps: [{ kind: "say", text: "Nothing to look up." }],
      tools: { mode: "executed", specs: [CATALOG_FIND], run },
      expect: { outcome: "say", toolMode: "executed" },
    };
    const result = await runAgentEval(testCase);
    expect(run).not.toHaveBeenCalled();
    expect(checkAgentEval(testCase, result)).toEqual(["toolRuns: expected at least one executed run, got none"]);
  });

  it("fails a case that runs into the tool-call limit without expecting it", async () => {
    const steps = Array.from({ length: 10 }, (_, index) =>
      ({ kind: "tool" as const, callId: `call-${index}`, name: "stock.list", input: {} }));
    const results = Object.fromEntries(steps.map((step) => [step.callId, "[]"]));
    const testCase: AgentEvalCase = {
      ...base, steps, tools: { mode: "simulated", specs: [STOCK_LIST], results }, expect: {},
    };
    const result = await runAgentEval(testCase);
    expect(result.outcome.kind).toBe("tool_limit");
    expect(checkAgentEval(testCase, result)).toEqual([expect.stringContaining("outcome: unexpected")]);
  });

  it("turns a failing executed tool into an error outcome", async () => {
    const testCase: AgentEvalCase = {
      ...base,
      steps: [{ kind: "tool", callId: "call-1", name: "catalog.find", input: {} }],
      tools: { mode: "executed", specs: [CATALOG_FIND], run: async () => { throw new Error("tool down"); } },
      expect: {},
    };
    const result = await runAgentEval(testCase);
    expect(result.outcome).toEqual({ kind: "error", message: "tool down" });
    expect(checkAgentEval(testCase, result)).toEqual([expect.stringContaining("outcome: unexpected")]);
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

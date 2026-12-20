import { describe, expect, it } from "vitest";

import { ToolRefusal, type ToolRefusalCode } from "../tools/contract";
import { runTurn } from "./run-turn";
import { classifyToolError } from "./tool-outcome";
import type { TurnTools } from "./ports";
import { fakeTools, memoryProposals, scriptedModel, toolsRunning, turnContext } from "./turn-fakes.test-helper";

const LOOKUP = { kind: "tool", callId: "call-1", name: "catalog.find", input: {} };
const SAY = { kind: "say", text: "Here is what I found." };
const refusing = (code: ToolRefusalCode) => toolsRunning(() => { throw new ToolRefusal(code, "row data that must never reach the model"); });
const go = (script: unknown[], tools: TurnTools = fakeTools()) => {
  const model = scriptedModel(script);
  return { model, result: runTurn({ context: turnContext(), message: "What is on hand?", history: [], model, tools, writer: memoryProposals().writer }) };
};
const lastToolMessage = (model: ReturnType<typeof scriptedModel>) => JSON.parse(model.seen.at(-1)!.at(-1)!.text);

describe("tool refusals are read by code", () => {
  it.each(["forbidden", "cost_hidden", "scope_mismatch", "invalid_context"] as const)(
    "tells the model %s is a refusal, lists it in the answer and never calls the answer grounded", async (code) => {
      const { model, result } = go([LOOKUP, SAY], refusing(code));
      expect(await result).toEqual({ kind: "answer", text: SAY.text, grounded: false, evidence: [], evidenceTrimmed: false,
        refusals: [{ callId: "call-1", tool: "catalog.find", code }], reads: [], readState: "refused" });
      const seen = lastToolMessage(model);
      expect(seen).toMatchObject({ refused: code });
      expect(seen.note).toMatch(/^[A-Z]/);
      expect(JSON.stringify(model.seen)).not.toContain("row data");
    });

  it("does not spend the fault budget on refusals: the model recovers with another lookup", async () => {
    let calls = 0;
    const tools = toolsRunning(() => {
      calls += 1;
      if (calls <= 2) throw new ToolRefusal("cost_hidden");
      return { data: { count: 6 }, evidence: [{ kind: "package", id: "p-1", label: "Sample Reserve 2019", asOf: "2026-12-01T10:00:00Z" }], truncated: false };
    });
    const { result } = go([LOOKUP, { ...LOOKUP, callId: "call-2" }, { ...LOOKUP, callId: "call-3" }, SAY], tools);
    expect(await result).toMatchObject({ kind: "answer", grounded: true,
      refusals: [{ callId: "call-1", code: "cost_hidden" }, { callId: "call-2", code: "cost_hidden" }],
      evidence: [{ callId: "call-3", observed: 1 }] });
  });

  it("still counts each refused call toward the tool-call limit", async () => {
    const { result } = go([LOOKUP], refusing("forbidden"));
    expect(await result).toEqual({ kind: "failed", reason: "tool_call_limit" });
  });

  it.each([
    ["invalid_input", "invalid_step"],
    ["unknown_tool", "unknown_tool"],
    ["stock_changed", "tool_error"],
    ["unavailable", "tool_error"],
    ["missing_evidence", "tool_error"],
    ["invalid_output", "tool_error"],
  ] as const)("feeds %s back once as a %s fault with its code, then fails on the second", async (code, reason) => {
    const once = go([LOOKUP, SAY], refusing(code));
    expect(await once.result).toMatchObject({ kind: "answer", grounded: false, refusals: [] });
    expect(lastToolMessage(once.model)).toEqual({ error: reason, code });
    expect(await go([LOOKUP], refusing(code)).result).toEqual({ kind: "failed", reason });
  });

  it("keeps an ordinary error's message and cause away from the model", async () => {
    const { model, result } = go([LOOKUP, SAY], toolsRunning(() => { throw new Error("row data"); }));
    expect(await result).toMatchObject({ kind: "answer", refusals: [] });
    expect(lastToolMessage(model)).toEqual({ error: "tool_error" });
  });

  it("reads only a real ToolRefusal: a look-alike object is an ordinary fault", () => {
    expect(classifyToolError({ name: "ToolRefusal", code: "forbidden" })).toEqual({ kind: "fault", reason: "tool_error" });
    expect(classifyToolError(new ToolRefusal("toString" as ToolRefusalCode))).toEqual({ kind: "fault", reason: "tool_error" });
  });
});

describe("grounding: an answer says whether this turn read any evidence", () => {
  it("marks an answer with no tool call as not grounded, whatever the text claims", async () => {
    const { result } = go([{ kind: "say", text: "You have 48 bottles of Sample Reserve on hand." }]);
    expect(await result).toMatchObject({ kind: "answer", grounded: false, evidence: [] });
  });

  it("marks an answer whose only lookup returned no evidence as not grounded", async () => {
    const { result } = go([LOOKUP, SAY], toolsRunning(() => ({ data: { described: false }, evidence: [], truncated: false })));
    expect(await result).toMatchObject({ kind: "answer", grounded: false, evidence: [] });
  });

  it("marks an answer backed by a lookup with evidence as grounded", async () => {
    const { result } = go([LOOKUP, SAY]);
    expect(await result).toMatchObject({ kind: "answer", grounded: true, evidence: [{ callId: "call-1" }] });
  });

  it("does not let earlier turns' history ground this one", async () => {
    const model = scriptedModel([SAY]);
    const history = [{ role: "assistant" as const, text: "{\"evidence\":[{\"kind\":\"package\"}]}" }];
    const result = await runTurn({ context: turnContext(), message: "And now?", history, model, tools: fakeTools(), writer: memoryProposals().writer });
    expect(result).toMatchObject({ kind: "answer", grounded: false });
  });
});

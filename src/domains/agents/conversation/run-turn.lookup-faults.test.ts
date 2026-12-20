import { describe, expect, it } from "vitest";

import { ToolRefusal } from "../tools/contract";
import { turnResultMessage } from "./messages";
import type { ModelStep, TurnResult, TurnTools } from "./ports";
import { READ_NOTICES } from "./read-labels";
import { runTurn } from "./run-turn";
import { fakeTools, memoryProposals, scriptedModel, toolsRunning, turnContext } from "./turn-fakes.test-helper";

/**
 * Which faults are failed lookups: a known tool, asked with valid input, that
 * threw (any error, or a refusal that is not about access, input or the name)
 * or returned a result that is not valid. A malformed step, input the tool's
 * schema refuses and an unknown tool name are the model's faults, not lookups.
 */
const LOOKUP = (callId = "call-1"): ModelStep => ({ kind: "tool", callId, name: "catalog.find", input: {} });
const SAY: ModelStep = { kind: "say", text: "Here is what I found." };

const go = (script: unknown[], tools: TurnTools) =>
  runTurn({ context: turnContext({ capabilities: ["can_view_catalog"] }), message: "What do we have?", history: [], model: scriptedModel(script),
    tools, writer: memoryProposals().writer });

const throwing = (error: unknown) => toolsRunning(() => { throw error; });
const labels = (result: TurnResult) => {
  if (result.kind !== "answer") throw new Error(`expected an answer, got ${JSON.stringify(result)}`);
  const loose = result as typeof result & { lookupFaults?: number };
  return { readState: loose.readState, lookupFaults: loose.lookupFaults, message: turnResultMessage(result) };
};

describe("failed lookups", () => {
  it.each([
    ["a tool that throws", throwing(new Error("connection reset"))],
    ["a tool that times out", throwing(new ToolRefusal("unavailable", "The records could not be read."))],
    ["a tool whose result the registry refuses", throwing(new ToolRefusal("invalid_output"))],
    ["a tool that returns a result that is not valid", fakeTools("bad-shape")],
  ])("labels %s as failed, never as nothing looked up", async (_name, tools) => {
    const seen = labels(await go([LOOKUP(), SAY], tools));
    expect(seen).toEqual({ readState: "failed", lookupFaults: 1, message: `${SAY.text}\n\n${READ_NOTICES.failed}` });
  });

  it.each([
    ["a malformed step", [{ kind: "write" }, SAY], fakeTools()],
    ["input the tool's schema refuses", [LOOKUP(), SAY], throwing(new ToolRefusal("invalid_input"))],
    ["a tool name the registry does not have", [LOOKUP(), SAY], throwing(new ToolRefusal("unknown_tool"))],
    ["a tool name the turn was not offered", [{ ...LOOKUP(), name: "stock.write" }, SAY], fakeTools()],
  ])("does not count %s as a failed lookup", async (_name, script, tools) => {
    const seen = labels(await go(script, tools));
    expect(seen).toEqual({ readState: "no_read", lookupFaults: undefined, message: `${SAY.text}\n\n${READ_NOTICES.no_read}` });
  });

  it("says refused before failed when no read returned", async () => {
    let calls = 0;
    const tools = toolsRunning(() => {
      calls += 1;
      throw calls === 1 ? new ToolRefusal("forbidden") : new Error("connection reset");
    });
    const seen = labels(await go([LOOKUP("call-1"), LOOKUP("call-2"), SAY], tools));
    expect(seen).toEqual({ readState: "refused", lookupFaults: 1, message: `${SAY.text}\n\n${READ_NOTICES.refused}` });
  });

  it("keeps the state from the reads that returned, and says another lookup failed", async () => {
    const ok = fakeTools();
    let calls = 0;
    const tools = toolsRunning((context, name, input) => {
      calls += 1;
      if (calls === 2) throw new Error("connection reset");
      return ok.run(context, name, input);
    });
    const seen = labels(await go([LOOKUP("call-1"), LOOKUP("call-2"), SAY], tools));
    expect(seen).toEqual({ readState: "rows", lookupFaults: 1, message: `${SAY.text}\n\n${READ_NOTICES.otherFailed}` });
  });

  it("adds no count when every lookup returned", async () => {
    const result = await go([LOOKUP(), SAY], fakeTools());
    expect(result).not.toHaveProperty("lookupFaults");
    expect(labels(result).message).toBe(SAY.text);
  });
});

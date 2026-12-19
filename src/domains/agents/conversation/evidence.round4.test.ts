import { describe, expect, it } from "vitest";

import type { EvidenceRef, TurnResult } from "./ports";
import { runTurn } from "./run-turn";
import { memoryProposals, scriptedModel, toolsRunning, turnContext } from "./turn-fakes.test-helper";

const SAY = { kind: "say", text: "Done." };
const call = (callId: string, query: string) => ({ kind: "tool", callId, name: "catalog.find", input: { query } });
const refs = (prefix: string, count: number, asOf = "2026-12-01T10:00:00Z"): EvidenceRef[] =>
  Array.from({ length: count }, (_, index) => ({ kind: "bottle", id: `${prefix}-${index}`, label: `${prefix} ${index}`, asOf }));

/** Each lookup answers with the references listed for its query. */
async function answer(calls: [string, EvidenceRef[]][]): Promise<Extract<TurnResult, { kind: "answer" }>> {
  const byQuery = new Map(calls);
  const tools = toolsRunning((_context, _name, input) => ({ data: { count: 1 }, evidence: byQuery.get((input as { query: string }).query) ?? [], truncated: false }));
  const script = [...calls.map(([query], index) => call(`call-${index + 1}`, query)), SAY];
  const result = await runTurn({ context: turnContext({ maxToolCalls: 8 }), message: "Count.", history: [], model: scriptedModel(script), tools, writer: memoryProposals().writer });
  if (result.kind !== "answer") throw new Error(`expected an answer, got ${JSON.stringify(result)}`);
  return result;
}

describe("round 4, item 1: evidence keeps its support per tool call", () => {
  it("keeps the second call's single reference when the first call filled the budget, and says what it dropped", async () => {
    const result = await answer([["a", refs("a", 200)], ["b", refs("b", 1)]]);
    expect(result.evidenceTrimmed).toBe(true);
    expect(result.evidence.map(({ callId, tool, observed, dropped, trimmed }) => ({ callId, tool, observed, dropped, trimmed }))).toEqual([
      { callId: "call-1", tool: "catalog.find", observed: 200, dropped: 1, trimmed: true },
      { callId: "call-2", tool: "catalog.find", observed: 1, dropped: 0, trimmed: false },
    ]);
    expect(result.evidence[0].refs).toEqual(refs("a", 199));
    expect(result.evidence[1].refs).toEqual(refs("b", 1));
  });

  it("keeps a newer observation of the same thing, from a later call or the same call", async () => {
    const older = { kind: "package", id: "p-1", label: "6 on hand", asOf: "2026-12-01T10:00:00Z" };
    const newer = { kind: "package", id: "p-1", label: "12 on hand", asOf: "2026-12-01T11:00:00Z" };
    const result = await answer([["a", [older]], ["b", [newer, older, newer]]]);
    expect(result.evidence.map((group) => group.refs)).toEqual([[older], [newer, older]]);
    expect(result.evidenceTrimmed).toBe(false);
  });

  it("shares the budget across three calls so each keeps its leading references", async () => {
    const result = await answer([["a", refs("a", 200)], ["b", refs("b", 200)], ["c", refs("c", 200)]]);
    expect(result.evidence.map((group) => [group.refs.length, group.dropped, group.trimmed])).toEqual([[67, 133, true], [67, 133, true], [66, 134, true]]);
    expect(result.evidence[2].refs).toEqual(refs("c", 66));
    expect(result.evidenceTrimmed).toBe(true);
  });

  it("leaves out a call that cited nothing and claims nothing was dropped when nothing was", async () => {
    const result = await answer([["a", []], ["b", refs("b", 2)]]);
    expect(result.evidence).toEqual([{ callId: "call-2", tool: "catalog.find", refs: refs("b", 2), observed: 2, dropped: 0, trimmed: false }]);
    expect(result.evidenceTrimmed).toBe(false);
  });
});

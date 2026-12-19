import { describe, expect, it } from "vitest";

import { TOOL_EVIDENCE_CEILING, TURN_EVIDENCE_LIMIT, evidenceCollector } from "./evidence";
import type { EvidenceRef } from "./ports";
import { runTurn } from "./run-turn";
import { memoryProposals, scriptedModel, toolsRunning, turnContext } from "./turn-fakes.test-helper";

const refs = (prefix: string, count: number): EvidenceRef[] =>
  Array.from({ length: count }, (_, index) => ({ kind: "bottle", id: `${prefix}-${index}`, label: `${prefix} ${index}`, asOf: "2026-12-01T10:00:00Z" }));
const LOOKUP = { kind: "tool", callId: "call-1", name: "catalog.find", input: { query: "Sample" } };
const SAY = { kind: "say", text: "Done." };

describe("round 5, item 5: the evidence collector keeps bounded state", () => {
  it("holds at most the leading 200 distinct references per call, with exact counts, over sixteen calls of 10,000", () => {
    const collector = evidenceCollector();
    for (let call = 0; call < 16; call += 1) {
      const many = refs(`c${call}`, TOOL_EVIDENCE_CEILING);
      collector.add(`call-${call}`, "catalog.find", [...many, ...many.slice(0, 50)]);
      expect(collector.retained()).toBeLessThanOrEqual((call + 1) * TURN_EVIDENCE_LIMIT);
    }
    const { evidence, evidenceTrimmed } = collector.result();
    expect(evidenceTrimmed).toBe(true);
    expect(evidence.map((group) => [group.observed, group.refs.length, group.dropped])).toEqual(
      Array.from({ length: 16 }, () => [TOOL_EVIDENCE_CEILING, 12, TOOL_EVIDENCE_CEILING - 12]).map((row, index) => (index < 8 ? [row[0], 13, row[0] - 13] : row)),
    );
    expect(evidence[0].refs[0]).toEqual(refs("c0", 1)[0]);
  });

  it.each([
    ["kind", { kind: "k".repeat(65) }],
    ["id", { id: "i".repeat(257) }],
    ["label", { label: "l".repeat(513) }],
    ["asOf", { asOf: "2".repeat(65) }],
  ])("refuses a tool result whose reference %s is over its bound as a tool_error", async (_field, override) => {
    const ref = { ...refs("x", 1)[0], ...override };
    const model = scriptedModel([LOOKUP, SAY]);
    const tools = toolsRunning(() => ({ data: {}, evidence: [ref], truncated: false }));
    const result = await runTurn({ context: turnContext(), message: "Look.", history: [], model, tools, writer: memoryProposals().writer });
    expect(result).toMatchObject({ kind: "answer", evidence: [] });
    expect(JSON.parse(model.seen.at(-1)!.at(-1)!.text)).toEqual({ error: "tool_error" });
  });

  it("keeps a reference at its bounds", async () => {
    const ref = { kind: "k".repeat(64), id: "i".repeat(256), label: "l".repeat(512), asOf: "2".repeat(64) };
    const tools = toolsRunning(() => ({ data: {}, evidence: [ref], truncated: false }));
    const result = await runTurn({ context: turnContext(), message: "Look.", history: [], model: scriptedModel([LOOKUP, SAY]), tools, writer: memoryProposals().writer });
    expect(result).toMatchObject({ kind: "answer", evidence: [{ callId: "call-1", refs: [ref], trimmed: false }] });
  });
});

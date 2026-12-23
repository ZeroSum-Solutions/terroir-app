import { describe, expect, it } from "vitest";

import type { ModelTurnReport, TurnModel, TurnTools } from "./ports";
import { runTurn } from "./run-turn";
import { APPROVAL, PACKAGE, memoryProposals, turnContext } from "./turn-fakes.test-helper";
import { outcomeOf, startTurnTrace } from "./turn-trace";

const PLANTED = { email: "guest.person@example.test", key: "sk-test-0123456789abcdefghij", uuid: "9a000000-0000-4000-8000-00000000000a", wine: "Planted Grand Reserve" };
const everything = JSON.stringify(PLANTED);
const spec = { name: "catalog_search", description: everything, inputJsonSchema: {} };

/** Tools that repeat every planted value in their result. */
const tools: TurnTools = {
  list: () => [spec],
  run: async () => ({ data: { ...PLANTED, approvalId: APPROVAL, packageId: PACKAGE }, truncated: false,
    evidence: [{ kind: "package", id: PLANTED.uuid, label: `${PLANTED.wine} ${PLANTED.email}`, asOf: "2026-06-15T12:00:00Z" }] }),
};
const report = (over: Partial<ModelTurnReport> = {}): ModelTurnReport => ({ mode: "live", model: "claude-test-1", fallback: "timeout", simpler: true, costCents: 4, ...over });

async function traced(steps: unknown[], reported: () => ModelTurnReport = report) {
  let index = 0, clock = 0;
  const trace = startTurnTrace("abc123abc123", () => { clock += 7; return clock; });
  const model: TurnModel = { next: async () => steps[index++] as never, report: reported };
  const result = await runTurn({ context: turnContext(), message: everything, history: [{ role: "user", text: everything }],
    model: trace.model(model), tools: trace.tools(tools), writer: memoryProposals().writer });
  return trace.record(outcomeOf(result));
}
const read = { kind: "tool", callId: PLANTED.uuid, name: "catalog_search", input: PLANTED };

describe("turn trace", () => {
  it("records the counted facts of a turn and no words, names, people or ids", async () => {
    const record = await traced([read, { kind: "say", text: everything }]);
    expect(record).toEqual({ event: "agent_turn", trace: "abc123abc123", mode: "live", model: "claude-test-1", steps: 2,
      tools: [{ name: "catalog_search", ms: 7 }], outcome: "answer", fallback: "timeout", evidence: 1, costCents: 4 });
    const line = JSON.stringify(record);
    for (const value of Object.values(PLANTED)) expect(line).not.toContain(value);
    expect(line).not.toMatch(/@|sk-|[0-9a-f]{8}-[0-9a-f]{4}/i);
    const context = turnContext();
    for (const id of [context.place.businessId, context.place.venueId, context.actor.userId, context.conversation.id]) expect(line).not.toContain(id);
  });

  it("still says when the model it watches never repeats what was said", () => {
    const next = async () => null as never;
    expect(startTurnTrace("t").model({ next, repeatsHistory: false }).repeatsHistory).toBe(false);
    expect(startTurnTrace("t").model({ next })).not.toHaveProperty("repeatsHistory");
  });

  it("names a refusal or a failure by its code", async () => {
    expect((await traced([{ kind: "propose", intent: PLANTED }])).outcome).toBe("refused:intent_invalid");
    expect((await traced([null, null])).outcome).toBe("failed:invalid_step");
  });

  it("writes only names it knows: a tool that was not offered, a model setting that is no model, a made-up reason", async () => {
    const unknown = await traced([{ ...read, name: PLANTED.key }, { kind: "say", text: "Six." }]);
    expect(unknown.tools).toEqual([]);
    for (const model of [PLANTED.key, PLANTED.email, PLANTED.uuid, "claude-3 and more"]) {
      expect((await traced([{ kind: "say", text: "Six." }], () => report({ model }))).model).toBe("other");
    }
    const odd = await traced([{ kind: "say", text: "Six." }], () => ({ mode: PLANTED.email, model: null, fallback: PLANTED.key, costCents: Number.NaN, simpler: false }) as never);
    expect(odd).toMatchObject({ mode: "unknown", model: null, fallback: null, costCents: 0 });
    const broken = await traced([{ kind: "say", text: "Six." }], () => { throw new Error(everything); });
    expect(broken).toMatchObject({ mode: "unknown", outcome: "answer" });
  });

  it("times a tool the turn stopped waiting for up to now", async () => {
    let clock = 0;
    const trace = startTurnTrace("t", () => clock);
    const watched = trace.tools({ list: () => [spec], run: () => new Promise(() => {}) });
    watched.list(turnContext());
    void watched.run(turnContext(), "catalog_search", {});
    clock = 90;
    expect(trace.record("failed:timed_out").tools).toEqual([{ name: "catalog_search", ms: 90 }]);
  });
});

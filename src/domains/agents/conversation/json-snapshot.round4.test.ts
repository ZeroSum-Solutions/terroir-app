import { describe, expect, it } from "vitest";

import type { ModelMessage, TurnTools } from "./ports";
import { runTurn } from "./run-turn";
import { APPROVAL, PACKAGE, memoryProposals, scriptedModel, toolsRunning, turnContext } from "./turn-fakes.test-helper";

const LOOKUP = { kind: "tool", callId: "call-1", name: "catalog.find", input: { query: "Sample" } };
const SAY = { kind: "say", text: "Done." };

/** Runs one lookup then an answer, and returns what the tool got and what the model saw. */
async function lookup(input: unknown, output: (input: unknown) => unknown = () => ({ data: {}, evidence: [], truncated: false })) {
  const received: unknown[] = [];
  const tools: TurnTools = toolsRunning((_context, _name, value) => { received.push(value); return output(value); });
  const model = scriptedModel([{ ...LOOKUP, input }, SAY]);
  const result = await runTurn({ context: turnContext(), message: "Look.", history: [], model, tools, writer: memoryProposals().writer });
  const seen: ModelMessage[] = model.seen.at(-1) ?? [];
  return { result, received, transcript: seen.filter((message) => message.callId === "call-1").map((message) => JSON.parse(message.text)) };
}

/** A data value whose reads can disagree with each other. */
function changing() {
  let reads = 0;
  return { value: { get count() { reads += 1; return reads; } }, reads: () => reads };
}

describe("round 4, item 2: the turn validates, records and uses one snapshot", () => {
  it("faults a tool input with a getter, never reading it and never running the tool", async () => {
    const getter = changing();
    const { result, received, transcript } = await lookup(getter.value);
    expect(result).toMatchObject({ kind: "answer" });
    expect(transcript.at(-1)).toEqual({ error: "invalid_step" });
    expect(received).toEqual([]);
    expect(getter.reads()).toBe(0);
  });

  it("refuses a tool output with a getter", async () => {
    const getter = changing();
    const { result, transcript } = await lookup({ query: "Sample" }, () => ({ data: getter.value, evidence: [], truncated: false }));
    expect(result).toMatchObject({ kind: "answer" });
    expect(transcript.at(-1)).toEqual({ error: "tool_error" });
  });

  it("shows the model exactly the value the tool got, even from an object that answers differently on each read", async () => {
    let reads = 0;
    const shifty = new Proxy({ count: 0 }, {
      getOwnPropertyDescriptor: (target, key) => (key === "count" ? { value: ++reads, writable: true, enumerable: true, configurable: true } : Reflect.getOwnPropertyDescriptor(target, key)),
      get: (target, key) => (key === "count" ? ++reads : Reflect.get(target, key)),
    });
    const { received, transcript } = await lookup(shifty);
    expect(received).toHaveLength(1);
    expect(transcript[0].input).toEqual(received[0]);
  });

  it.each([
    ["a non-enumerable toJSON", () => Object.defineProperty({ count: 1 }, "toJSON", { value: () => ({ count: 2 }), enumerable: false })],
    ["an inherited toJSON", () => Object.assign(Object.create({ toJSON: () => ({ count: 2 }) }), { count: 1 })],
    ["an array subclass", () => { class Rows extends Array<number> {} return Rows.from([1, 2]); }],
    ["an array with a function property", () => Object.assign([1, 2], { extra: () => 3 })],
    ["an array with a data property", () => Object.assign([1, 2], { extra: 3 })],
    ["an own __proto__ key", () => JSON.parse('{"__proto__": {"admin": true}, "count": 1}')],
  ])("treats tool data with %s as a tool fault", async (_label, make) => {
    const { result, transcript } = await lookup({ query: "Sample" }, () => ({ data: { rows: make() }, evidence: [], truncated: false }));
    expect(result).toMatchObject({ kind: "answer" });
    expect(transcript.at(-1)).toEqual({ error: "tool_error" });
  });

  it.each([
    ["a non-enumerable toJSON", Object.defineProperty({ query: "a" }, "toJSON", { value: () => ({ query: "b" }), enumerable: false })],
    ["an array subclass", (() => { class Terms extends Array<string> {} return { terms: Terms.from(["a"]) }; })()],
    ["an own __proto__ key", JSON.parse('{"__proto__": {"venueId": "x"}, "query": "a"}')],
  ])("faults a tool input with %s and never runs the tool", async (_label, input) => {
    const { result, received, transcript } = await lookup(input);
    expect(result).toMatchObject({ kind: "answer" });
    expect(transcript.at(-1)).toEqual({ error: "invalid_step" });
    expect(received).toEqual([]);
  });

  it("passes null-prototype objects, nested arrays, empty objects and a very long string unchanged", async () => {
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { name: "Sample" });
    const long = "x".repeat(1_000_000);
    const data = { bare, grid: [[1, [2, []]], []], empty: {}, long, none: null, ok: true };
    const { result, received, transcript } = await lookup({ nested: [[{}]], bare }, () => ({ data, evidence: [], truncated: false }));
    expect(result).toMatchObject({ kind: "answer" });
    expect(received[0]).toEqual({ nested: [[{}]], bare: { name: "Sample" } });
    expect(transcript[0].input).toEqual(received[0]);
    expect(transcript[1]).toEqual({ data: { ...data, bare: { name: "Sample" } }, truncated: false });
  });

  it("hands the tool what the transcript shows for an omitted input ({} since round 5, item 3)", async () => {
    const { received, transcript } = await lookup(undefined);
    expect(received).toEqual([{}]);
    expect(transcript[0].input).toEqual({});
  });

  it("refuses a proposal intent with a getter and writes nothing", async () => {
    let reads = 0;
    const intent = { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, sourceRef: "DEL-6", get packageCount() { reads += 1; return "6"; } };
    const store = memoryProposals();
    const result = await runTurn({ context: turnContext(), message: "Receive.", history: [], model: scriptedModel([{ kind: "propose", intent }]),
      tools: toolsRunning(() => null), writer: store.writer });
    expect(result).toEqual({ kind: "refused", reason: "intent_invalid" });
    expect(store.calls).toEqual([]);
    expect(reads).toBe(0);
  });
});

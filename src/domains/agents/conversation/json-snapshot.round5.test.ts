import { describe, expect, it } from "vitest";

import { MAX_NODES } from "./json-value";
import type { ModelMessage, TurnTools } from "./ports";
import { runTurn } from "./run-turn";
import { memoryProposals, scriptedModel, toolsRunning, turnContext } from "./turn-fakes.test-helper";

const LOOKUP = { kind: "tool", callId: "call-1", name: "catalog.find", input: { query: "Sample" } };
const SAY = { kind: "say", text: "Done." };
const EMPTY = () => ({ data: {}, evidence: [], truncated: false });

/** Runs one scripted step then an answer, and returns what the tool got and what the model saw for call-1. */
async function lookup(step: unknown, output: (input: unknown) => unknown = EMPTY) {
  const received: unknown[] = [];
  const tools: TurnTools = toolsRunning((_context, _name, value) => { received.push(value); return output(value); });
  const model = scriptedModel([step, SAY]);
  const result = await runTurn({ context: turnContext(), message: "Look.", history: [], model, tools, writer: memoryProposals().writer });
  const seen: ModelMessage[] = model.seen.at(-1) ?? [];
  return { result, received, seen, transcript: seen.filter((message) => message.callId === "call-1").map((message) => JSON.parse(message.text)) };
}

/** A tree of `depth` levels where every level points twice at the level below: tiny in memory, 2^depth nodes when expanded. */
function shared(depth: number, reads?: { count: number }) {
  let node: unknown[] = [1];
  for (let level = 0; level < depth; level += 1) {
    const plain = [node, node];
    node = reads ? new Proxy(plain, { getOwnPropertyDescriptor(target, key) {
      reads.count += 1;
      if (reads.count > 2_000_000) throw new Error("unbounded walk");
      return Reflect.getOwnPropertyDescriptor(target, key);
    } }) : plain;
  }
  return node;
}

describe("round 5, item 2: a snapshot has node, size and array-length budgets", () => {
  it("refuses a shared subtree that expands past the node budget, as tool input and as tool output", async () => {
    const input = await lookup({ ...LOOKUP, input: { tree: shared(20) } });
    expect(input.transcript.at(-1)).toEqual({ error: "invalid_step" });
    expect(input.received).toEqual([]);
    const output = await lookup(LOOKUP, () => ({ data: shared(20), evidence: [], truncated: false }));
    expect(output.transcript.at(-1)).toEqual({ error: "tool_error" });
  });

  it("stops walking once over budget, so the work itself is bounded", async () => {
    const reads = { count: 0 };
    const { transcript, received } = await lookup({ ...LOOKUP, input: shared(30, reads) });
    expect(transcript.at(-1)).toEqual({ error: "invalid_step" });
    expect(received).toEqual([]);
    // At most one `length` read and one entry read per node; the full tree would need about 2^31.
    expect(reads.count).toBeLessThanOrEqual(2 * MAX_NODES);
  });

  it("refuses a very wide array before reading its elements", async () => {
    const reads = { count: 0 };
    const wide = new Proxy(Array.from({ length: 20_000 }, () => 0), { getOwnPropertyDescriptor(target, key) {
      if (key !== "length") reads.count += 1;
      return Reflect.getOwnPropertyDescriptor(target, key);
    } });
    const { transcript } = await lookup(LOOKUP, () => ({ data: { rows: wide }, evidence: [], truncated: false }));
    expect(transcript.at(-1)).toEqual({ error: "tool_error" });
    expect(reads.count).toBe(0);
  });

  it("refuses a huge string, and strings that are each fine but too large together", async () => {
    const huge = await lookup(LOOKUP, () => ({ data: { text: "x".repeat(3_000_000) }, evidence: [], truncated: false }));
    expect(huge.transcript.at(-1)).toEqual({ error: "tool_error" });
    const part = "y".repeat(900_000);
    const together = await lookup(LOOKUP, () => ({ data: [part, part, part], evidence: [], truncated: false }));
    expect(together.transcript.at(-1)).toEqual({ error: "tool_error" });
    const hugeInput = await lookup({ ...LOOKUP, input: { query: "z".repeat(3_000_000) } });
    expect(hugeInput.transcript.at(-1)).toEqual({ error: "invalid_step" });
    expect(hugeInput.received).toEqual([]);
  });

  it("still passes an array of 10,000 entries and a 1,000,000-character string", async () => {
    const rows = Array.from({ length: 10_000 }, (_, index) => index);
    const { result, transcript } = await lookup(LOOKUP, () => ({ data: { rows, text: "x".repeat(1_000_000) }, evidence: [], truncated: false }));
    expect(result).toMatchObject({ kind: "answer" });
    expect(transcript.at(-1).data.rows).toHaveLength(10_000);
  });
});

describe("round 5, item 3: a missing, undefined or null tool input is {}", () => {
  const { input: _omitted, ...absent } = LOOKUP;
  it.each([
    ["the property absent", absent],
    ["undefined", { ...LOOKUP, input: undefined }],
    ["null", { ...LOOKUP, input: null }],
  ])("runs the tool with {} when the input is %s, and records {}", async (_label, step) => {
    const { result, received, transcript } = await lookup(step);
    expect(result).toMatchObject({ kind: "answer" });
    expect(received).toEqual([{}]);
    expect(transcript[0]).toEqual({ tool: "catalog.find", input: {} });
  });

  it("lets the tool's own schema refuse {} when it needs fields", async () => {
    const { received, transcript } = await lookup({ ...LOOKUP, name: "catalog.find", input: null }, (input) => {
      if (typeof (input as { bottleId?: unknown }).bottleId !== "string") throw new Error("bottleId is required");
      return EMPTY();
    });
    expect(received).toEqual([{}]);
    expect(transcript.at(-1)).toEqual({ error: "tool_error" });
  });
});

describe("round 5, item 4: reading the model step never escapes the turn, and -0 is 0", () => {
  it.each([
    ["the input", { kind: "tool", callId: "call-1", name: "catalog.find", get input() { throw new Error("boom"); } }],
    ["the kind", { get kind() { throw new Error("boom"); }, text: "Hi." }],
    ["the keys", new Proxy({ kind: "say", text: "Hi." }, { ownKeys() { throw new Error("boom"); } })],
  ])("turns a throwing read of %s on the outer step into invalid_step", async (_label, step) => {
    const { result, received, seen } = await lookup(step);
    expect(result).toMatchObject({ kind: "answer", text: "Done." });
    expect(received).toEqual([]);
    expect(seen.filter((message) => message.role === "tool").map((message) => JSON.parse(message.text))).toEqual([{ error: "invalid_step" }]);
  });

  it("gives the tool 0, not -0, matching the transcript", async () => {
    const { received, transcript } = await lookup({ ...LOOKUP, input: { count: -0, nested: [-0] } });
    const got = received[0] as { count: number; nested: number[] };
    expect(Object.is(got.count, 0)).toBe(true);
    expect(Object.is(got.nested[0], 0)).toBe(true);
    expect(transcript[0]).toEqual({ tool: "catalog.find", input: { count: 0, nested: [0] } });
  });
});

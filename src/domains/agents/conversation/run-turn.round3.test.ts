import { describe, expect, it } from "vitest";

import { ProposalError } from "../proposal";
import { TOOL_EVIDENCE_CEILING, TURN_EVIDENCE_LIMIT } from "./evidence";
import type { EvidenceRef, TurnContext, TurnResult, TurnTools } from "./ports";
import { runTurn } from "./run-turn";
import { APPROVAL, BUSINESS, PACKAGE, VENUE, fakeTools, memoryProposals, scriptedModel, toolsRunning, turnContext } from "./turn-fakes.test-helper";

const SIX = { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" };
const PROPOSE = { kind: "propose", intent: SIX };
const PREPARED = { kind: "propose", intent: { kind: "receive.commit_prepared_cost", draftId: "d0000000-0000-0000-0000-000000000001", revision: 1 } };
const LOOKUP = { kind: "tool", callId: "call-1", name: "catalog.find", input: { query: "Sample" } };
const SAY = { kind: "say", text: "Done." };
const SCOPE = { businessId: BUSINESS, venueId: VENUE };
const UNDO_KEY = "61000000-0000-0000-0000-00000000000a";
const FULL = ["can_receive", "enter_cost", "view_cost", "can_correct"];

const go = (script: unknown[], tools: TurnTools = fakeTools(), store = memoryProposals(), context: TurnContext = turnContext()) =>
  runTurn({ context, message: "Receive six bottles.", history: [], model: scriptedModel(script), tools, writer: store.writer });

function proposalOf(result: TurnResult) {
  if (result.kind !== "proposal") throw new Error(`expected a proposal, got ${JSON.stringify(result)}`);
  return result.proposal;
}

const refs = (count: number): EvidenceRef[] =>
  Array.from({ length: count }, (_, index) => ({ kind: "bottle", id: `b-${index}`, label: `Bottle ${index}`, asOf: "2026-12-01T10:00:00Z" }));

describe("round 3, item 1: the fake desk authorizes each decision as 0170 does", () => {
  it("lets a correction-only operator undo a costless proposal", async () => {
    const store = memoryProposals();
    const proposal = proposalOf(await go([LOOKUP, PROPOSE], fakeTools(), store));
    await store.desk.confirm(SCOPE, { proposalId: proposal.id, digest: proposal.digest });
    store.actAs(["can_correct"]);
    const undone = await store.desk.undo(SCOPE, { proposalId: proposal.id, digest: proposal.digest, undoKey: UNDO_KEY, reason: "Miscount" });
    expect(undone.undoState).toBe("undone");
    expect(store.stock.bottles).toBe(0);
  });

  it("shows canUndo only to someone who holds the correction grant", async () => {
    const store = memoryProposals(["can_receive"]);
    const proposal = proposalOf(await go([LOOKUP, PROPOSE], fakeTools(), store));
    const confirmed = await store.desk.confirm(SCOPE, { proposalId: proposal.id, digest: proposal.digest });
    expect(confirmed).toMatchObject({ status: "executed", undoEligible: true, canUndo: false });
    store.actAs(["can_correct"]);
    expect((await store.desk.list(SCOPE))[0].canUndo).toBe(true);
  });

  it.each([
    ["confirm", (store: ReturnType<typeof memoryProposals>, id: string, digest: string) => store.desk.confirm(SCOPE, { proposalId: id, digest })],
    ["reject", (store: ReturnType<typeof memoryProposals>, id: string, digest: string) => store.desk.reject(SCOPE, { proposalId: id, digest, reason: "No" })],
  ])("refuses a prepared-cost %s without the private grant", async (_label, decide) => {
    const store = memoryProposals(FULL);
    const proposal = proposalOf(await go([PREPARED], fakeTools(), store, turnContext({ capabilities: FULL })));
    store.actAs(["can_receive", "can_correct"]);
    await expect(decide(store, proposal.id, proposal.digest)).rejects.toEqual(new ProposalError("STOCK_PERMISSION_DENIED"));
    store.actAs(FULL);
    await expect(decide(store, proposal.id, proposal.digest)).resolves.toBeDefined();
  });

  it("refuses a prepared-cost undo without the private grant, even with the correction grant", async () => {
    const store = memoryProposals(FULL);
    const proposal = proposalOf(await go([PREPARED], fakeTools(), store, turnContext({ capabilities: FULL })));
    await store.desk.confirm(SCOPE, { proposalId: proposal.id, digest: proposal.digest });
    store.actAs(["can_correct"]);
    expect((await store.desk.list(SCOPE))[0].canUndo).toBe(false);
    await expect(store.desk.undo(SCOPE, { proposalId: proposal.id, digest: proposal.digest, undoKey: UNDO_KEY, reason: "Miscount" }))
      .rejects.toEqual(new ProposalError("STOCK_PERMISSION_DENIED"));
  });
});

describe("round 3, item 4: the fake compares uuid values, not text", () => {
  it("replays a propose whose uuids differ only in case", async () => {
    const store = memoryProposals();
    const first = proposalOf(await go([LOOKUP, PROPOSE], fakeTools(), store));
    const draft = store.calls[0].draft;
    if (draft.kind !== "receive.commit") throw new Error("expected a costless draft");
    const shouted = { ...draft, id: draft.id.toUpperCase(), payload: { ...draft.payload, approvalId: APPROVAL.toUpperCase(), operationKey: draft.payload.operationKey.toUpperCase() } };
    expect((await store.writer.propose({ businessId: BUSINESS.toUpperCase(), venueId: VENUE.toUpperCase() }, shouted)).id).toBe(first.id);
    expect(store.rows.size).toBe(1);
  });

  it("replays an undo whose key differs only in case", async () => {
    const store = memoryProposals();
    const proposal = proposalOf(await go([LOOKUP, PROPOSE], fakeTools(), store));
    await store.desk.confirm(SCOPE, { proposalId: proposal.id, digest: proposal.digest });
    const undo = { proposalId: proposal.id, digest: proposal.digest, undoKey: UNDO_KEY, reason: "Miscount" };
    const first = await store.desk.undo(SCOPE, undo);
    expect(await store.desk.undo(SCOPE, { ...undo, undoKey: UNDO_KEY.toUpperCase() })).toEqual(first);
    expect(store.stock.bottles).toBe(0);
  });
});

describe("round 3, item 2: long evidence lists are trimmed, not faults", () => {
  // Integration: a result may carry at most the tool contract's 200 references (the registry's own
  // ceiling), so trimming happens across calls: two full lookups share the turn's 200 evenly.
  it("accepts two full 200-reference lookups and marks the answer as trimmed", async () => {
    const tools = toolsRunning(() => ({ data: { rows: 200 }, evidence: refs(TOOL_EVIDENCE_CEILING), truncated: false }));
    const result = await go([LOOKUP, { ...LOOKUP, callId: "c2" }, SAY], tools);
    expect(result).toMatchObject({ kind: "answer", text: "Done.", evidenceTrimmed: true });
    expect(result.kind === "answer" && result.evidence.map((group) => [group.refs.length, group.dropped]))
      .toEqual([[TURN_EVIDENCE_LIMIT / 2, TOOL_EVIDENCE_CEILING / 2], [TURN_EVIDENCE_LIMIT / 2, TOOL_EVIDENCE_CEILING / 2]]);
  });

  it("keeps a whole 200-reference result untrimmed", async () => {
    const tools = toolsRunning(() => ({ data: {}, evidence: refs(200), truncated: false }));
    expect(await go([LOOKUP, SAY], tools)).toMatchObject({ kind: "answer", evidence: [{ refs: refs(200), dropped: 0, trimmed: false }], evidenceTrimmed: false });
  });

  it("does not mark a short list as trimmed", async () => {
    const tools = toolsRunning(() => ({ data: {}, evidence: refs(3), truncated: false }));
    expect(await go([LOOKUP, SAY], tools)).toMatchObject({ evidenceTrimmed: false, evidence: [{ refs: refs(3), trimmed: false }] });
  });

  it("still treats more than the hard ceiling as a tool fault", async () => {
    const tools = toolsRunning(() => ({ data: {}, evidence: refs(TOOL_EVIDENCE_CEILING + 1), truncated: false }));
    expect(await go([LOOKUP], tools)).toEqual({ kind: "failed", reason: "tool_error" });
  });
});

describe("round 3, item 3: tool input and output must be plain JSON data", () => {
  it.each([
    ["a function", { data: () => 6 }],
    ["a function inside data", { data: { count: () => 6 } }],
    ["undefined inside data", { data: { count: undefined } }],
    ["undefined in an array", { data: [1, undefined] }],
    ["a hole in an array", { data: new Array(2) }],
    ["missing data", {}],
    ["a symbol", { data: Symbol("six") }],
    ["a symbol key", { data: { [Symbol("six")]: 6 } }],
    ["a non-finite number", { data: { count: Number.POSITIVE_INFINITY } }],
    ["NaN", { data: Number.NaN }],
    ["a class instance", { data: new Date("2026-12-01T10:00:00Z") }],
  ])("treats a tool output with %s as a tool fault", async (_label, output) => {
    const tools = toolsRunning(() => ({ evidence: [], truncated: false, ...output }));
    expect(await go([LOOKUP], tools)).toEqual({ kind: "failed", reason: "tool_error" });
    expect(await go([LOOKUP, SAY], tools)).toMatchObject({ kind: "answer" });
  });

  it.each([
    ["a function", { count: () => 6 }],
    ["undefined inside the input", { count: undefined }],
    ["a non-finite number", { count: Number.NEGATIVE_INFINITY }],
    ["a symbol", Symbol("six")],
  ])("treats a model tool input with %s as an invalid step and never runs the tool", async (_label, input) => {
    const runs: unknown[] = [];
    const tools = toolsRunning((_context, _name, received) => { runs.push(received); return { data: {}, evidence: [], truncated: false }; });
    expect(await go([{ ...LOOKUP, input }], tools)).toEqual({ kind: "failed", reason: "invalid_step" });
    expect(runs).toEqual([]);
  });

  it("accepts an omitted input and plain nested data", async () => {
    const seen: string[] = [];
    const model = { next: async ({ messages }: { messages: { text: string }[] }) => {
      seen.push(messages.at(-1)!.text);
      return seen.length === 1 ? { kind: "tool" as const, callId: "c1", name: "catalog.find", input: undefined } : { kind: "say" as const, text: "Done." };
    } };
    const tools = toolsRunning(() => ({ data: { rows: [{ id: "p-1", count: 6, open: true, note: null }] }, evidence: [], truncated: true }));
    const result = await runTurn({ context: turnContext(), message: "Look.", history: [], model, tools, writer: memoryProposals().writer });
    expect(result.kind).toBe("answer");
    expect(JSON.parse(seen[1])).toEqual({ data: { rows: [{ id: "p-1", count: 6, open: true, note: null }] }, truncated: true });
  });
});

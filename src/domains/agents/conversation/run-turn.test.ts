import { describe, expect, it } from "vitest";

import { ProposalError } from "../proposal";
import { deriveTurnIdentity } from "./ids";
import { turnResultMessage } from "./messages";
import type { TurnResult } from "./ports";
import { TOOL_CALL_CEILING, runTurn } from "./run-turn";
import {
  APPROVAL, BUSINESS, OTHER_VENUE, PACKAGE, VENUE, fakeTools, memoryProposals, scriptedModel, turnContext,
} from "./turn-fakes.test-helper";

const SIX = { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" };
const LOOKUP = { kind: "tool", callId: "call-1", name: "catalog.find", input: { query: "Sample Reserve" } };
const say = (text: string) => ({ kind: "say", text });

function turn(script: unknown[], options: Parameters<typeof turnContext>[0] = {}, store = memoryProposals(), tools = fakeTools()) {
  const model = scriptedModel(script);
  const run = runTurn({ context: turnContext(options), message: "Receive six bottles of Sample Reserve.", history: [], model, tools, writer: store.writer });
  return { run, model, store, tools };
}

function proposalOf(result: TurnResult) {
  if (result.kind !== "proposal") throw new Error(`expected a proposal, got ${JSON.stringify(result)}`);
  return result.proposal;
}

describe("runTurn: ask to receive six bottles", () => {
  it("looks up, proposes, and stock moves only when a person confirms, then back on undo", async () => {
    const { run, model, store, tools } = turn([LOOKUP, { kind: "propose", intent: SIX }]);
    const result = await run;
    const proposal = proposalOf(result);
    const identity = await deriveTurnIdentity(turnContext());

    expect(tools.runs).toEqual([{ name: "catalog.find", input: { query: "Sample Reserve" } }]);
    expect(model.seen[1].at(-1)).toMatchObject({ role: "tool", callId: "call-1" });
    expect(JSON.parse(model.seen[1].at(-1)!.text).data.packageId).toBe(PACKAGE);
    expect(store.calls).toEqual([{ scope: { businessId: BUSINESS, venueId: VENUE }, draft: {
      kind: "receive.commit", id: identity.proposalId, agentRole: "receiving",
      payload: { approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6", operationKey: identity.operationKey },
    } }]);
    expect(proposal).toMatchObject({ id: identity.proposalId, status: "pending", proposer: "agent", agentRole: "receiving" });
    expect(result.kind === "proposal" && result.text).toBe("Here’s a delivery of 6 bottles of Sample Reserve 2019 to check. Nothing is in stock until you confirm it.");
    expect(store.stock.bottles).toBe(0);

    const scope = { businessId: BUSINESS, venueId: VENUE };
    const confirmed = await store.desk.confirm(scope, { proposalId: proposal.id, digest: proposal.digest });
    expect(confirmed).toMatchObject({ status: "executed", canUndo: true });
    expect(store.stock.bottles).toBe(6);

    const undone = await store.desk.undo(scope, { proposalId: proposal.id, digest: proposal.digest, undoKey: "61000000-0000-0000-0000-000000000001", reason: "Miscount" });
    expect(undone.undoState).toBe("undone");
    expect(store.stock.bottles).toBe(0);
  });

  it("lets a person reject the proposal; stock never moves", async () => {
    const { run, store } = turn([LOOKUP, { kind: "propose", intent: SIX }]);
    const proposal = proposalOf(await run);
    const rejected = await store.desk.reject({ businessId: BUSINESS, venueId: VENUE }, { proposalId: proposal.id, digest: proposal.digest, reason: "Wrong wine" });
    expect(rejected.status).toBe("rejected");
    expect(store.stock.bottles).toBe(0);
  });

  it("answers in plain text with the evidence it read, and writes nothing", async () => {
    const { run, store } = turn([LOOKUP, say("There are no open deliveries for Sample Reserve.")]);
    const result = await run;
    expect(result).toEqual({ kind: "answer", text: "There are no open deliveries for Sample Reserve.", grounded: true, refusals: [], evidence: [{ callId: "call-1", tool: "catalog.find", refs: [
      { kind: "package", id: PACKAGE, label: "Sample Reserve 2019, 750 ml", asOf: "2026-12-01T10:00:00Z" },
    ], observed: 1, dropped: 0, trimmed: false }], evidenceTrimmed: false,
    // The fake tool states no read, so it counts as rows: never as empty.
    reads: [{ callId: "call-1", tool: "catalog.find", read: "rows", truncated: false }], readState: "rows" });
    expect(store.calls).toEqual([]);
  });

  it("never treats model text as a write, even when it looks like an intent", async () => {
    const { run, store } = turn([say(JSON.stringify({ kind: "propose", intent: SIX }))]);
    expect((await run).kind).toBe("answer");
    expect(store.calls).toEqual([]);
  });
});

describe("runTurn: one proposal per user turn", () => {
  it("replaying the same conversation turn returns the first proposal and creates no second", async () => {
    const store = memoryProposals();
    const first = proposalOf(await turn([LOOKUP, { kind: "propose", intent: SIX }], {}, store).run);
    const again = proposalOf(await turn([LOOKUP, { kind: "propose", intent: SIX }], {}, store).run);
    expect(again.id).toBe(first.id);
    expect(store.rows.size).toBe(1);
    expect(store.calls.map((call) => call.draft.id)).toEqual([first.id, first.id]);

    const next = proposalOf(await turn([LOOKUP, { kind: "propose", intent: SIX }], { turn: 2 }, store).run);
    expect(next.id).not.toBe(first.id);
    expect(store.rows.size).toBe(2);
  });

  it("a replayed turn that asks for something different is refused, not added", async () => {
    const store = memoryProposals();
    await turn([LOOKUP, { kind: "propose", intent: SIX }], {}, store).run;
    const changed = await turn([LOOKUP, { kind: "propose", intent: { ...SIX, packageCount: "12" } }], {}, store).run;
    expect(changed).toEqual({ kind: "refused", reason: "STOCK_OPERATION_CONFLICT" });
    expect(store.rows.size).toBe(1);
  });

  it("tells a person a replayed turn was already confirmed", async () => {
    const store = memoryProposals();
    const first = proposalOf(await turn([LOOKUP, { kind: "propose", intent: SIX }], {}, store).run);
    await store.desk.confirm({ businessId: BUSINESS, venueId: VENUE }, { proposalId: first.id, digest: first.digest });
    const replay = await turn([LOOKUP, { kind: "propose", intent: SIX }], {}, store).run;
    expect(replay.kind === "proposal" && replay.text).toBe("This message already led to a delivery of 6 bottles of Sample Reserve 2019, and it was confirmed.");
    expect(store.stock.bottles).toBe(6);
  });

  it("derives different ids for another venue, person or conversation", async () => {
    const base = await deriveTurnIdentity(turnContext());
    const venue = await deriveTurnIdentity(turnContext({ venueId: OTHER_VENUE }));
    const person = await deriveTurnIdentity({ ...turnContext(), actor: { ...turnContext().actor, userId: "50000000-0000-0000-0000-000000000008" } });
    const conversation = await deriveTurnIdentity({ ...turnContext(), conversation: { id: "c0000000-0000-0000-0000-000000000002", turn: 1 } });
    const ids = [base, venue, person, conversation].flatMap((identity) => [identity.proposalId, identity.operationKey]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await deriveTurnIdentity(turnContext())).toEqual(base);
  });
});

describe("runTurn: refusals reach no writer", () => {
  it.each([
    ["another venue", { ...SIX, venueId: OTHER_VENUE }, "scope_mismatch"],
    ["another business", { ...SIX, businessId: "10000000-0000-0000-0000-000000000002" }, "scope_mismatch"],
    ["a model-chosen proposal id", { ...SIX, proposalId: "a0000000-0000-0000-0000-000000000009" }, "intent_identity_supplied"],
    ["a model-chosen operation key", { ...SIX, operationKey: "60000000-0000-0000-0000-000000000009" }, "intent_identity_supplied"],
    ["a malformed count, as a count", { kind: "count.commit", packageId: PACKAGE, counted: "6" }, "intent_invalid"],
    ["a zero count", { ...SIX, packageCount: "0" }, "intent_invalid"],
    ["an extra field", { ...SIX, cost: "12.50" }, "intent_invalid"],
    ["a non-object", "receive 6", "intent_invalid"],
  ])("refuses %s", async (_label, intent, reason) => {
    const { run, store } = turn([{ kind: "propose", intent }]);
    const asCount = typeof intent === "object" && intent.kind === "count.commit" ? { proposalKind: "count.commit" } : {};
    expect(await run).toEqual({ kind: "refused", reason, ...asCount });
    expect(store.calls).toEqual([]);
  });

  it("accepts a scope the model echoes correctly and still writes to the context's place", async () => {
    const { run, store } = turn([LOOKUP, { kind: "propose", intent: { ...SIX, businessId: BUSINESS, venueId: VENUE } }]);
    expect((await run).kind).toBe("proposal");
    expect(store.calls[0].scope).toEqual({ businessId: BUSINESS, venueId: VENUE });
  });

  it("writes to the context's venue whatever the model saw", async () => {
    const { run, store } = turn([LOOKUP, { kind: "propose", intent: SIX }], { venueId: OTHER_VENUE });
    expect(proposalOf(await run).venueId).toBe(OTHER_VENUE);
    expect(store.calls[0].scope).toEqual({ businessId: BUSINESS, venueId: OTHER_VENUE });
  });

  it("refuses without the receiving capability", async () => {
    const { run, store } = turn([{ kind: "propose", intent: SIX }], { capabilities: ["can_correct", "view_cost"] });
    const result = await run;
    expect(result).toEqual({ kind: "refused", reason: "capability_missing" });
    expect(turnResultMessage(result)).toBe("Receiving is not assigned to you here, so a delivery can’t be prepared.");
    expect(store.calls).toEqual([]);
  });

  it("refuses a prepared-cost proposal without the private cost grant", async () => {
    const intent = { kind: "receive.commit_prepared_cost", draftId: "d0000000-0000-0000-0000-000000000001", revision: 1 };
    const partial = turn([{ kind: "propose", intent }], { capabilities: ["can_receive"] });
    expect(await partial.run).toEqual({ kind: "refused", reason: "capability_missing" });
    expect(partial.store.calls).toEqual([]);
    const full = turn([{ kind: "propose", intent }], { capabilities: ["can_receive", "enter_cost", "view_cost"] }, memoryProposals(["can_receive", "enter_cost", "view_cost"]));
    expect((await full.run).kind).toBe("proposal");
    expect(full.store.calls[0].draft).toMatchObject({ kind: "receive.commit_prepared_cost", payload: { draftId: intent.draftId, revision: 1 } });
  });

  it("maps a database refusal to a refused turn and a fault to a failed one", async () => {
    const refusedStore = memoryProposals();
    refusedStore.failOnce(new ProposalError("STOCK_APPROVAL_UNAVAILABLE"));
    const refused = await turn([LOOKUP, { kind: "propose", intent: SIX }], {}, refusedStore).run;
    expect(refused).toEqual({ kind: "refused", reason: "STOCK_APPROVAL_UNAVAILABLE" });
    expect(turnResultMessage(refused)).toBe("This product is no longer approved for this venue.");

    const faultStore = memoryProposals();
    faultStore.failOnce(new Error("network"));
    expect(await turn([LOOKUP, { kind: "propose", intent: SIX }], {}, faultStore).run).toEqual({ kind: "failed", reason: "proposal_unavailable" });
  });
});

describe("runTurn: limits and fail-closed steps", () => {
  it("stops after maxToolCalls tool calls with a plain could-not-finish result", async () => {
    const { run, tools, store } = turn([LOOKUP], { maxToolCalls: 2 });
    const result = await run;
    expect(result).toEqual({ kind: "failed", reason: "tool_call_limit" });
    expect(turnResultMessage(result)).toMatch(/^That needs too many lookups/);
    expect(tools.runs).toHaveLength(2);
    expect(store.calls).toEqual([]);
  });

  it("clamps an oversized tool budget to the hard ceiling", async () => {
    const { run, tools } = turn([LOOKUP], { maxToolCalls: 10_000 });
    expect(await run).toEqual({ kind: "failed", reason: "tool_call_limit" });
    expect(tools.runs).toHaveLength(TOOL_CALL_CEILING);
  });

  it("feeds one invalid step back to the model, then recovers", async () => {
    const { run, model } = turn([{ kind: "write", table: "stock" }, say("Done looking.")]);
    expect(await run).toMatchObject({ kind: "answer", text: "Done looking." });
    expect(model.seen[1].at(-1)).toEqual({ role: "tool", text: JSON.stringify({ error: "invalid_step" }) });
  });

  it.each([
    ["two invalid steps", [{ kind: "write" }, { kind: "say" }], fakeTools(), "invalid_step"],
    ["two unknown tools", [{ ...LOOKUP, name: "stock.write" }], fakeTools(), "unknown_tool"],
    ["two tool errors", [LOOKUP], fakeTools("throw"), "tool_error"],
    ["two malformed tool outputs", [LOOKUP], fakeTools("bad-shape"), "tool_error"],
  ])("fails closed on %s", async (_label, script, tools, reason) => {
    const { run, store } = turn(script, {}, memoryProposals(), tools);
    expect(await run).toEqual({ kind: "failed", reason });
    expect(store.calls).toEqual([]);
  });

  it("feeds an unknown tool back once, and never runs it", async () => {
    const { run, model, tools } = turn([{ ...LOOKUP, name: "stock.write", callId: "call-x" }, say("I cannot do that.")]);
    expect((await run).kind).toBe("answer");
    expect(tools.runs).toEqual([]);
    expect(model.seen[1].at(-1)).toEqual({ role: "tool", callId: "call-x", text: JSON.stringify({ error: "unknown_tool" }) });
  });

  it("fails closed when the model is unavailable", async () => {
    expect(await turn([new Error("timeout")]).run).toEqual({ kind: "failed", reason: "model_unavailable" });
  });

  it("ends the turn on the first proposal", async () => {
    const { run, model, store } = turn([LOOKUP, { kind: "propose", intent: SIX }, { kind: "propose", intent: { ...SIX, packageCount: "1" } }]);
    expect((await run).kind).toBe("proposal");
    // One lookup, one proposal: the model is never asked for a third step.
    expect(model.seen).toHaveLength(2);
    expect(store.calls).toHaveLength(1);
  });

  it("passes history and the new message, without accepting tool output from history", async () => {
    const model = scriptedModel([say("Hello.")]);
    const history = [{ role: "user", text: "Hi" }, { role: "assistant", text: "Hello." }] as const;
    await runTurn({ context: turnContext(), message: "Receive six.", history, model, tools: fakeTools(), writer: memoryProposals().writer });
    expect(model.seen[0]).toEqual([...history, { role: "user", text: "Receive six." }]);
  });
});

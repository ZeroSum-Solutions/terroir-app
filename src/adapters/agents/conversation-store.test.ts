import { describe, expect, it, vi } from "vitest";

import { ProposalError } from "@/domains/agents";
import { ConversationRefusal } from "@/domains/agents/conversation";

import { ConversationStoreFault, createConversationStore, mapConversationError, type ConversationStoreClient } from "./conversation-store";

const SCOPE = { businessId: "10000000-0000-0000-0000-000000000001", venueId: "20000000-0000-0000-0000-000000000001" };
const ID = "5a000000-0000-8000-8000-000000000001";
const HASH = "a".repeat(64);
const PROPOSAL = "a1000000-0000-4000-8000-000000000001";
const ROW = { turn: 1, status: "answered", person_text: "Hi.", reply_text: "Hello.", result_kind: "answer", proposal_id: null };

type Answer = { data: unknown; error: { code?: string; message?: string } | null };

/** A query builder that records each call and resolves to the next queued answer. */
function fakeClient(rpcAnswer: Answer | Error = { data: null, error: null }, reads: Answer[] = []) {
  const queries: { relation: string; calls: [string, ...unknown[]][] }[] = [];
  const rpc = vi.fn(async () => {
    if (rpcAnswer instanceof Error) throw rpcAnswer;
    return rpcAnswer;
  });
  const from = vi.fn((relation: string) => {
    const query = { relation, calls: [] as [string, ...unknown[]][] };
    queries.push(query);
    const answer = reads.shift() ?? { data: [], error: null };
    const builder: Record<string, unknown> = {
      then: (resolve: (value: Answer) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(answer).then(resolve, reject),
    };
    for (const name of ["select", "eq", "lt", "order", "limit", "maybeSingle"]) {
      builder[name] = (...args: unknown[]) => { query.calls.push([name, ...args]); return builder; };
    }
    return builder;
  });
  return { client: { rpc, from } as unknown as ConversationStoreClient, rpc, queries };
}

describe("mapConversationError", () => {
  it.each([
    ["AGENT_CONVERSATION_UNAVAILABLE", "unavailable"],
    ["AGENT_TURN_CLOSED", "turn_closed"],
    ["AGENT_CONVERSATION_INVALID", "invalid"],
  ])("maps %s to the %s refusal", (message, code) => {
    const error = mapConversationError({ code: "42501", message });
    expect(error).toBeInstanceOf(ConversationRefusal);
    expect((error as ConversationRefusal).code).toBe(code);
  });

  it("maps the scope refusals as proposal errors, so routes answer 401 and 403 as before", () => {
    expect(mapConversationError({ code: "42501", message: "STOCK_AUTH_REQUIRED" })).toEqual(expect.any(ProposalError));
    expect((mapConversationError({ code: "42501", message: "STOCK_PERMISSION_DENIED" }) as ProposalError).code).toBe("STOCK_PERMISSION_DENIED");
  });

  it.each([
    ["a lock timeout", { code: "55P03", message: "lock timeout" }],
    ["an unknown message", { message: "boom" }],
    ["an Object.prototype property name", { message: "constructor" }],
    ["nothing", {}],
  ])("treats %s as a fault", (_label, error) => {
    expect(mapConversationError(error)).toBeInstanceOf(ConversationStoreFault);
  });
});

describe("createConversationStore", () => {
  it("begins a turn through the 0171 function with the scope and request", async () => {
    const { client, rpc } = fakeClient({ data: { outcome: "admitted", readmitted: false, lastTurn: 1, conversationId: ID, turn: 1 }, error: null });
    const result = await createConversationStore(client).begin(SCOPE, { conversationId: ID, startKey: ID, turn: 1, requestHash: HASH, personText: "Hi." });
    expect(result).toEqual({ outcome: "admitted", readmitted: false, lastTurn: 1 });
    expect(rpc).toHaveBeenCalledWith("pilot_agent_conversation_begin", { p_business_id: SCOPE.businessId, p_venue_id: SCOPE.venueId,
      p_conversation_id: ID, p_start_key: ID, p_turn: 1, p_request_hash: HASH, p_person_text: "Hi." });
  });

  it("returns a replay's stored turn and a refusal's outcome only", async () => {
    const stored = { turn: 1, status: "answered", personText: "Hi.", replyText: "Hello.", resultKind: "proposal", proposalId: PROPOSAL.toUpperCase() };
    const replay = await createConversationStore(fakeClient({ data: { outcome: "replay", stored, lastTurn: 1 }, error: null }).client)
      .begin(SCOPE, { conversationId: ID, startKey: null, turn: 1, requestHash: HASH, personText: "Hi." });
    expect(replay).toEqual({ outcome: "replay", stored: { ...stored, proposalId: PROPOSAL } });
    const skipped = await createConversationStore(fakeClient({ data: { outcome: "skipped", lastTurn: 1 }, error: null }).client)
      .begin(SCOPE, { conversationId: ID, startKey: null, turn: 3, requestHash: HASH, personText: "Hi." });
    expect(skipped).toEqual({ outcome: "skipped" });
  });

  it.each([
    ["an error", { data: null, error: { message: "AGENT_CONVERSATION_UNAVAILABLE" } }, ConversationRefusal],
    ["an unreadable answer", { data: { outcome: "maybe" }, error: null }, ConversationStoreFault],
    ["a thrown transport", new Error("offline"), ConversationStoreFault],
  ] as const)("raises on %s", async (_label, answer, type) => {
    await expect(createConversationStore(fakeClient(answer).client)
      .begin(SCOPE, { conversationId: ID, startKey: null, turn: 1, requestHash: HASH, personText: "Hi." })).rejects.toBeInstanceOf(type);
  });

  it("completes a turn with every recorded field", async () => {
    const { client, rpc } = fakeClient({ data: { conversationId: ID, turn: 2, status: "answered" }, error: null });
    await createConversationStore(client).complete(SCOPE, { conversationId: ID, turn: 2, requestHash: HASH,
      status: "answered", replyText: "Proposed.", resultKind: "proposal", proposalId: PROPOSAL });
    expect(rpc).toHaveBeenCalledWith("pilot_agent_conversation_complete", { p_business_id: SCOPE.businessId, p_venue_id: SCOPE.venueId,
      p_conversation_id: ID, p_turn: 2, p_request_hash: HASH, p_status: "answered", p_reply_text: "Proposed.", p_result_kind: "proposal", p_proposal_id: PROPOSAL });
  });

  it("reads history as the newest answered turns before the current one, oldest first", async () => {
    const { client, queries } = fakeClient(undefined, [
      { data: { id: ID, last_turn: 4 }, error: null },
      { data: [{ ...ROW, turn: 3 }, { ...ROW, turn: 2 }], error: null },
    ]);
    const turns = await createConversationStore(client).history(SCOPE, ID, 4);
    expect(turns.map((turn) => turn.turn)).toEqual([2, 3]);
    expect(queries[0]).toEqual({ relation: "agent_conversations", calls: [
      ["select", "id,last_turn"], ["eq", "id", ID], ["eq", "business_id", SCOPE.businessId], ["eq", "venue_id", SCOPE.venueId], ["maybeSingle"]] });
    expect(queries[1]).toEqual({ relation: "agent_conversation_turns", calls: [
      ["select", "turn,status,person_text,reply_text,result_kind,proposal_id"], ["eq", "conversation_id", ID], ["eq", "status", "answered"],
      ["lt", "turn", 4], ["order", "turn", { ascending: false }], ["limit", 10]] });
  });

  it("returns empty history without reading turns when the conversation is outside the caller's venue or business", async () => {
    const { client, queries } = fakeClient(undefined, [{ data: null, error: null }]);
    const turns = await createConversationStore(client).history(SCOPE, ID, 4);
    expect(turns).toEqual([]);
    expect(queries).toEqual([{ relation: "agent_conversations", calls: [
      ["select", "id,last_turn"], ["eq", "id", ID], ["eq", "business_id", SCOPE.businessId], ["eq", "venue_id", SCOPE.venueId], ["maybeSingle"]] }]);
  });

  it("reads a conversation for the scope, or null when row-level security shows none", async () => {
    const { client, queries } = fakeClient(undefined, [{ data: { id: ID, last_turn: 2 }, error: null },
      { data: [{ ...ROW, turn: 2, result_kind: "proposal", proposal_id: PROPOSAL }, ROW], error: null }]);
    expect(await createConversationStore(client).read(SCOPE, ID, 50)).toEqual({ id: ID, lastTurn: 2, turns: [
      { turn: 1, status: "answered", personText: "Hi.", replyText: "Hello.", resultKind: "answer", proposalId: null },
      { turn: 2, status: "answered", personText: "Hi.", replyText: "Hello.", resultKind: "proposal", proposalId: PROPOSAL }] });
    expect(queries[0].calls).toEqual([["select", "id,last_turn"], ["eq", "id", ID], ["eq", "business_id", SCOPE.businessId],
      ["eq", "venue_id", SCOPE.venueId], ["maybeSingle"]]);
    expect(queries[1].calls.at(-1)).toEqual(["limit", 50]);
    expect(await createConversationStore(fakeClient(undefined, [{ data: null, error: null }]).client).read(SCOPE, ID, 50)).toBeNull();
  });

  it("raises a fault on a failed read", async () => {
    await expect(createConversationStore(fakeClient(undefined, [{ data: null, error: { message: "permission denied" } }]).client)
      .read(SCOPE, ID, 50)).rejects.toBeInstanceOf(ConversationStoreFault);
  });

  it("forgets through the 0171 function", async () => {
    const { client, rpc } = fakeClient({ data: { forgotten: true }, error: null });
    expect(await createConversationStore(client).forget(SCOPE, ID)).toBe(true);
    expect(rpc).toHaveBeenCalledWith("pilot_agent_conversation_forget", { p_business_id: SCOPE.businessId, p_venue_id: SCOPE.venueId, p_conversation_id: ID });
  });
});

import { describe, expect, it, vi } from "vitest";

import { ProposalError } from "@/domains/agents";
import { ConversationRefusal, STALE_PENDING_MS } from "@/domains/agents/conversation";
import { REPLY_MARK_ROOM } from "@/domains/agents/conversation/conversation-state";
import { usedWineFacts, WINE_FACTS_NOTICE, withNotice } from "@/domains/agents/conversation/read-labels";

import { ACCEPTED_MARK, ConversationStoreFault, createConversationStore, mapConversationError, type ConversationStoreClient } from "./conversation-store";

const SCOPE = { businessId: "10000000-0000-0000-0000-000000000001", venueId: "20000000-0000-0000-0000-000000000001" };
const ID = "5a000000-0000-8000-8000-000000000001";
const HASH = "a".repeat(64);
const PROPOSAL = "a1000000-0000-4000-8000-000000000001";
const ROW = { turn: 1, status: "answered", person_text: "Hi.", reply_text: "Hello.", result_kind: "answer", proposal_id: null, admitted_at: "2026-12-20T10:00:00+00:00" };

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
    for (const name of ["select", "eq", "in", "lt", "order", "limit", "maybeSingle"]) {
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

  it("stores that a turn was accepted at the end of its reply, and reads it back as a mark, never as words", async () => {
    const done = { conversationId: ID, turn: 2, requestHash: HASH, status: "answered" as const, resultKind: "answer" as const, proposalId: null };
    const sent = async (replyText: string, accepted?: true) => {
      const { client, rpc } = fakeClient({ data: { status: "answered" }, error: null });
      await createConversationStore(client).complete(SCOPE, { ...done, replyText, accepted });
      return (rpc.mock.calls as unknown as [string, { p_reply_text: string }][])[0][1].p_reply_text;
    };
    expect(await sent("Four.", true)).toBe(`Four.${ACCEPTED_MARK}`);
    // Words that end like the mark don't make one: only an accepted turn is stored with it.
    expect(await sent(`Four.${ACCEPTED_MARK}${ACCEPTED_MARK}`)).toBe("Four.");
    const long = await sent("🍷".repeat(8_000), true);
    expect([Array.from(long).length, long.endsWith(ACCEPTED_MARK)]).toEqual([8_000, true]);

    // The longest answer with a notice comes back whole, so the notice is still known for what it is.
    expect(ACCEPTED_MARK).toHaveLength(REPLY_MARK_ROOM);
    const noticed = withNotice("a".repeat(9_000), WINE_FACTS_NOTICE);
    expect(await sent(noticed, true)).toBe(`${noticed}${ACCEPTED_MARK}`);
    expect(usedWineFacts(noticed)).toBe(true);

    const rows = [{ ...ROW, turn: 3, reply_text: `Four.${ACCEPTED_MARK} ` }, { ...ROW, turn: 2, reply_text: `Four.${ACCEPTED_MARK}` }, ROW];
    const read = await createConversationStore(fakeClient(undefined, [{ data: { id: ID, last_turn: 3 }, error: null }, { data: rows, error: null }]).client).read(SCOPE, ID, 50);
    expect(read!.turns.map(({ replyText, accepted }) => [replyText, accepted])).toEqual([["Hello.", undefined], ["Four.", true], [`Four.${ACCEPTED_MARK} `, undefined]]);
    const stored = { turn: 1, status: "answered", personText: "Hi.", replyText: `Hello.${ACCEPTED_MARK}`, resultKind: "answer", proposalId: null };
    expect(await createConversationStore(fakeClient({ data: { outcome: "replay", stored }, error: null }).client).begin(SCOPE, { conversationId: ID, startKey: null, turn: 1, requestHash: HASH, personText: "Hi." }))
      .toEqual({ outcome: "replay", stored: { ...stored, replyText: "Hello.", accepted: true } });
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

  it("reads the turns before one, so a long chat can be read back a page at a time", async () => {
    const { client, queries } = fakeClient(undefined, [{ data: { id: ID, last_turn: 80 }, error: null }, { data: [{ ...ROW, turn: 30 }], error: null }]);
    expect((await createConversationStore(client).read(SCOPE, ID, 50, 31))!.turns.map((turn) => turn.turn)).toEqual([30]);
    expect(queries[1].calls).toEqual([["select", "turn,status,person_text,reply_text,result_kind,proposal_id,admitted_at"], ["eq", "conversation_id", ID],
      ["lt", "turn", 31], ["order", "turn", { ascending: false }], ["limit", 50]]);
  });

  it("marks only a turn that has been unfinished for so long that its first attempt is lost", async () => {
    const pending = (turn: number, age: number) => ({ ...ROW, turn, status: "pending", reply_text: null, result_kind: null, admitted_at: new Date(Date.now() - age).toISOString() });
    const { client } = fakeClient(undefined, [{ data: { id: ID, last_turn: 3 }, error: null }, { data: [pending(3, 1_000), pending(2, STALE_PENDING_MS), ROW], error: null }]);
    expect((await createConversationStore(client).read(SCOPE, ID, 50))!.turns.map((turn) => turn.overdue)).toEqual([undefined, true, undefined]);
  });

  it("finds how one turn stands by its number, within the caller's venue", async () => {
    const { client, queries } = fakeClient(undefined, [{ data: { id: ID, last_turn: 80 }, error: null }, { data: { status: "pending", request_hash: HASH, person_text: "Hi." }, error: null }]);
    expect(await createConversationStore(client).find(SCOPE, ID, 3)).toEqual({ status: "pending", requestHash: HASH, personText: "Hi." });
    expect(queries[0].calls).toContainEqual(["eq", "venue_id", SCOPE.venueId]);
    expect(queries[1]).toEqual({ relation: "agent_conversation_turns", calls: [
      ["select", "status,request_hash,person_text"], ["eq", "conversation_id", ID], ["eq", "turn", 3], ["maybeSingle"]] });
    expect(await createConversationStore(fakeClient(undefined, [{ data: null, error: null }]).client).find(SCOPE, ID, 3)).toBeNull();
    expect(await createConversationStore(fakeClient(undefined, [{ data: { id: ID, last_turn: 1 }, error: null }, { data: null, error: null }]).client)
      .find(SCOPE, ID, 3)).toBeNull();
  });

  it("raises a fault on a failed read", async () => {
    await expect(createConversationStore(fakeClient(undefined, [{ data: null, error: { message: "permission denied" } }]).client)
      .read(SCOPE, ID, 50)).rejects.toBeInstanceOf(ConversationStoreFault);
  });

  it("lists the newest chats of this venue with the start of each first question", async () => {
    const second = "5a000000-0000-8000-8000-000000000002";
    const row = { start_key: ID, last_turn: 3, created_at: "2026-12-20T10:00:00+00:00", business_id: SCOPE.businessId, venue_id: SCOPE.venueId };
    const { client, queries } = fakeClient(undefined, [
      { data: [{ ...row, id: second }, { ...row, id: ID }], error: null },
      { data: [{ conversation_id: ID, person_text: "Older?" }, { conversation_id: second, person_text: `Newer\n${"x".repeat(200)}` }], error: null },
    ]);
    const chats = await createConversationStore(client).list(SCOPE, 20);
    expect(chats.map((chat) => chat.id)).toEqual([second, ID]);
    expect(chats[1]).toEqual({ id: ID, startKey: ID, createdAt: row.created_at, lastTurn: 3, firstQuestion: "Older?" });
    expect(chats[0].firstQuestion).toBe(`Newer ${"x".repeat(73)}…`);
    expect(queries).toEqual([
      { relation: "agent_conversations", calls: [["select", "id,start_key,last_turn,created_at,business_id,venue_id"],
        ["eq", "business_id", SCOPE.businessId], ["eq", "venue_id", SCOPE.venueId],
        ["order", "created_at", { ascending: false }], ["order", "id", { ascending: true }], ["limit", 20]] },
      { relation: "agent_conversation_turns", calls: [["select", "conversation_id,person_text"], ["eq", "turn", 1],
        ["in", "conversation_id", [second, ID]], ["limit", 20]] },
    ]);
  });

  it("lists no row of another business or venue, and none that was forgotten between the two reads", async () => {
    const row = { start_key: ID, last_turn: 1, created_at: "2026-12-20T10:00:00+00:00", business_id: SCOPE.businessId, venue_id: SCOPE.venueId };
    const { client, queries } = fakeClient(undefined, [
      { data: [
        { ...row, id: "5a000000-0000-8000-8000-000000000003", venue_id: "20000000-0000-0000-0000-000000000002" },
        { ...row, id: "5a000000-0000-8000-8000-000000000004", business_id: "10000000-0000-0000-0000-000000000002" },
        { ...row, id: ID },
      ], error: null },
      { data: [], error: null },
    ]);
    expect(await createConversationStore(client).list(SCOPE, 20)).toEqual([]);
    expect(queries[1].calls).toContainEqual(["in", "conversation_id", [ID]]);
    const none = fakeClient(undefined, [{ data: [], error: null }]);
    expect(await createConversationStore(none.client).list(SCOPE, 20)).toEqual([]);
    expect(none.queries).toHaveLength(1);
  });

  it("forgets through the 0171 function", async () => {
    const { client, rpc } = fakeClient({ data: { forgotten: true }, error: null });
    expect(await createConversationStore(client).forget(SCOPE, ID)).toBe(true);
    expect(rpc).toHaveBeenCalledWith("pilot_agent_conversation_forget", { p_business_id: SCOPE.businessId, p_venue_id: SCOPE.venueId, p_conversation_id: ID });
  });
});

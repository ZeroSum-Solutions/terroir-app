import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationStoreFault } from "@/adapters/agents/conversation-store";
import { deriveConversationId, deriveTurnIdentity, RELOAD_TURN_LIMIT, type TurnContext } from "@/domains/agents/conversation";
import { scriptedModel, toolsRunning } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { BOTTLE, LOT, PLACE, countProposalSummary, countProposalView, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { FAKE_BUSINESS_A, FAKE_BUSINESS_B, FAKE_VENUE_A1, FAKE_VENUE_B1, fakeScopeClient, fakeVenueGrant, type FakeResult } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore, type MemoryConversationStore } from "../../turn/conversation-store.test-helper";
import { FIRST_TURN, ISSUED, OWNER, START_KEY, placedContext } from "../../turn/turn-route.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
const resolveAssistantMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("../../turn/assistant", () => ({ resolveTurnAssistant: resolveAssistantMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("../../turn/conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import { POST } from "../../turn/route";
import { DELETE, GET } from "./route";

const SCOPE = { businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
const OTHER = "90000000-0000-4000-8000-000000000009";
const PROPOSAL = "a1000000-0000-4000-8000-000000000001";
const UNLISTED = "a1000000-0000-4000-8000-000000000002";
const UNAVAILABLE = { message: "This conversation is not available here. Start a new conversation." };

const call = (handler: typeof GET, id: string, method: string) =>
  handler(new Request(`http://127.0.0.1:3140/api/pilot/agent/conversations/${id}`, { method }), { params: Promise.resolve({ id }) });
const get = (id = ISSUED) => call(GET, id, "GET");
const remove = (id = ISSUED) => call(DELETE, id, "DELETE");

let store: MemoryConversationStore;
let person: ReturnType<typeof fakeScopeClient>;

function signIn(rpc: FakeResult | (() => Promise<FakeResult>) = { data: [proposalView({ id: PROPOSAL, status: "executed" })], error: null },
  user: { id: string } | null = { id: OWNER.userId }) {
  person = fakeScopeClient({ rpc, user });
  createClientMock.mockResolvedValue(person);
}

/** A held conversation: turn n answered "Reply n.", turn 2 proposed PROPOSAL, turn 3 proposed one no longer listed. */
function hold(count: number, scope = SCOPE, id = ISSUED) {
  const turns = new Map(Array.from({ length: count }, (_, index) => {
    const turn = index + 1;
    const proposalId = turn === 2 ? PROPOSAL : turn === 3 ? UNLISTED : null;
    return [turn, { turn, requestHash: "0".repeat(64), status: "answered" as const, admittedAt: 0, personText: `Message ${turn}.`,
      replyText: `Reply ${turn}.`, resultKind: proposalId ? "proposal" as const : "answer" as const, proposalId }];
  }));
  store.held.set(id, { id, scope, startKey: START_KEY, lastTurn: count, turns });
}

beforeEach(() => {
  vi.clearAllMocks();
  store = resetConversationStore();
  signIn();
});

// clearAllMocks does not restore a spy: restore here so a failed assertion never leaves console.error silenced.
afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/pilot/agent/conversations/[id]: reload", () => {
  it("returns the stored turns in order with each proposal's current status", async () => {
    hold(3);
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      scope: SCOPE,
      conversation: { id: ISSUED, lastTurn: 3 },
      turns: [
        { turn: 1, status: "answered", personText: "Message 1.", replyText: "Reply 1.", resultKind: "answer", proposalId: null, proposalStatus: null, proposalUndoState: null },
        { turn: 2, status: "answered", personText: "Message 2.", replyText: "Reply 2.", resultKind: "proposal", proposalId: PROPOSAL, proposalStatus: "executed", proposalUndoState: "not_undone" },
        { turn: 3, status: "answered", personText: "Message 3.", replyText: "Reply 3.", resultKind: "proposal", proposalId: UNLISTED, proposalStatus: null, proposalUndoState: null },
      ],
    });
    expect(store.read).toHaveBeenCalledWith(SCOPE, ISSUED, RELOAD_TURN_LIMIT);
    expect(person.rpcCalls).toEqual([
      { name: "pilot_agent_list_proposals", args: { p_tenant_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1 } },
      { name: "pilot_agent_list_proposals_by_kind", args: { p_tenant_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1, p_kinds: ["count.commit"] } },
    ]);
  });

  it("says that a confirmed proposal was undone since, which its status alone doesn't", async () => {
    signIn({ data: [proposalView({ id: PROPOSAL, status: "executed", undoState: "undone" })], error: null });
    hold(2);
    expect((await (await get()).json()).turns[1]).toMatchObject({ proposalStatus: "executed", proposalUndoState: "undone" });
  });

  it("reads the turns before one", async () => {
    hold(60);
    const before = (value: string) => GET(new Request(`http://127.0.0.1:3140/api/pilot/agent/conversations/${ISSUED}?before=${value}`), { params: Promise.resolve({ id: ISSUED }) });
    const newest = (await (await get()).json()).turns;
    expect([newest[0].turn, newest.at(-1).turn]).toEqual([11, 60]);
    expect((await (await before("11")).json()).turns.map((turn: { turn: number }) => turn.turn)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const wrong of ["0", "-1", "x", "1.5", ""]) expect((await before(wrong)).status).toBe(400);
  });

  it("reloads a receiving turn exactly as before, reading the receiving list alone when it lists every proposal", async () => {
    hold(2);
    const body = await (await get()).json();
    expect(body.turns[1]).toEqual({ turn: 2, status: "answered", personText: "Message 2.", replyText: "Reply 2.", resultKind: "proposal",
      proposalId: PROPOSAL, proposalStatus: "executed", proposalUndoState: "not_undone" });
    expect(person.rpcCalls).toEqual([{ name: "pilot_agent_list_proposals", args: { p_tenant_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1 } }]);
  });

  it("reloads a stored count turn with its count proposal's status, read by kind on the person's session and scope", async () => {
    signIn(async () => (person.rpcCalls.at(-1)?.name === "pilot_agent_list_proposals_by_kind"
      ? { data: [countProposalSummary({ id: UNLISTED, status: "rejected", businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 })], error: null }
      : { data: [proposalView({ id: PROPOSAL, status: "executed" })], error: null }));
    hold(3);
    const body = await (await get()).json();
    expect(body.turns.map((turn: { proposalStatus: string | null }) => turn.proposalStatus)).toEqual([null, "executed", "rejected"]);
    expect(person.rpcCalls.map((rpc) => rpc.name)).toEqual(["pilot_agent_list_proposals", "pilot_agent_list_proposals_by_kind"]);
    expect(person.rpcCalls[1].args).toEqual({ p_tenant_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1, p_kinds: ["count.commit"] });
  });

  /** Answers the receiving read with `receiving` and the by-kind count read with `counts`. */
  const lists = (receiving: FakeResult, counts: FakeResult) => signIn(async () =>
    (person.rpcCalls.at(-1)?.name === "pilot_agent_list_proposals_by_kind" ? counts : receiving));
  const statuses = async () => {
    const response = await get();
    expect(response.status).toBe(200);
    return (await response.json()).turns.map((turn: { proposalStatus: string | null }) => turn.proposalStatus);
  };

  it.each([
    ["another venue", { venueId: FAKE_VENUE_B1 }],
    ["another business", { businessId: FAKE_BUSINESS_B }],
    ["no venue", { venueId: null }],
  ])("never attaches a count row for a stored turn's id that names %s", async (_label, foreign) => {
    lists({ data: [], error: null }, { data: [countProposalSummary({ id: UNLISTED, status: "executed", ...foreign })], error: null });
    hold(3);
    expect(await statuses()).toEqual([null, null, null]);
  });

  it.each([
    ["another venue", { venueId: FAKE_VENUE_B1 }],
    ["another business", { businessId: FAKE_BUSINESS_B }],
  ])("never attaches a receiving row for a stored turn's id that names %s", async (_label, foreign) => {
    lists({ data: [proposalView({ id: PROPOSAL, status: "executed", ...foreign })], error: null }, { data: [], error: null });
    hold(2);
    expect(await statuses()).toEqual([null, null]);
  });

  it("compares scope ids case-insensitively, as the route canonicalises them", async () => {
    // Hex letters, so the rows' uppercase ids differ from the scope's lowercase ones and only canonicalising matches them.
    const business = "b0000000-0000-4000-8000-00000000000a";
    const venue = "c0000000-0000-4000-8000-0000000000fe";
    const upper = { businessId: business.toUpperCase(), venueId: venue.toUpperCase() };
    expect(upper).not.toEqual({ businessId: business, venueId: venue });
    const counts = { data: [countProposalSummary({ id: UNLISTED, status: "rejected", ...upper })], error: null };
    const receiving = { data: [proposalView({ id: PROPOSAL, status: "executed", ...upper })], error: null };
    person = fakeScopeClient({ user: { id: OWNER.userId },
      rpc: async () => (person.rpcCalls.at(-1)?.name === "pilot_agent_list_proposals_by_kind" ? counts : receiving),
      grants: { data: [fakeVenueGrant({ tenant_id: business, venue_id: venue })], error: null },
      businesses: { data: [{ id: business, name: "Business C" }], error: null },
      venues: { data: [{ id: venue, business_id: business, name: "Venue C1" }], error: null } });
    createClientMock.mockResolvedValue(person);
    const id = await deriveConversationId({ ...OWNER, businessId: business, venueId: venue }, START_KEY);
    hold(3, { businessId: business, venueId: venue }, id);
    const response = await get(id);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.scope).toEqual({ businessId: business, venueId: venue });
    expect(body.turns.map((turn: { proposalStatus: string | null }) => turn.proposalStatus)).toEqual([null, "executed", "rejected"]);
  });

  it.each([
    ["a database fault", { data: null, error: { code: "XX000", message: "internal" } }, "proposal_unavailable"],
    ["a refusal", { data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } }, "STOCK_PERMISSION_DENIED"],
    ["an unreadable list", { data: [{ kind: "count.commit", id: UNLISTED }], error: null }, "proposal_unreadable"],
  ])("degrades to null statuses when only the count read fails with %s, logging only the error kind", async (_label, failure, reason) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    lists({ data: [], error: null }, failure);
    hold(2);
    expect(await statuses()).toEqual([null, null]);
    expect(person.rpcCalls.map((rpc) => rpc.name)).toEqual(["pilot_agent_list_proposals", "pilot_agent_list_proposals_by_kind"]);
    expect(errors.mock.calls).toEqual([["[pilot/agent/conversations] count read degraded", { reason }]]);
  });

  it("logs nothing when the count read succeeds", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    lists({ data: [], error: null }, { data: [countProposalSummary({ id: UNLISTED, status: "rejected" })], error: null });
    hold(3);
    expect(await statuses()).toEqual([null, null, "rejected"]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("keeps the receiving list's status when the count read fails for another turn", async () => {
    lists({ data: [proposalView({ id: PROPOSAL, status: "executed" })], error: null }, { data: null, error: { message: "internal" } });
    hold(3);
    expect(await statuses()).toEqual([null, "executed", null]);
  });

  it("still answers 503 when the receiving read fails, without reading counts", async () => {
    lists({ data: null, error: { code: "XX000", message: "internal" } }, { data: [], error: null });
    hold(2);
    const response = await get();
    expect(response.status).toBe(503);
    expect(person.rpcCalls.map((rpc) => rpc.name)).toEqual(["pilot_agent_list_proposals"]);
  });

  it("keeps a receiving status from the receiving list even if a count row carries the same id", async () => {
    signIn(async () => (person.rpcCalls.at(-1)?.name === "pilot_agent_list_proposals_by_kind"
      ? { data: [countProposalSummary({ id: PROPOSAL, status: "pending" }), countProposalSummary({ id: UNLISTED, status: "executed" })], error: null }
      : { data: [proposalView({ id: PROPOSAL, status: "rejected" })], error: null }));
    hold(3);
    const body = await (await get()).json();
    expect(body.turns.map((turn: { proposalStatus: string | null }) => turn.proposalStatus)).toEqual([null, "rejected", "executed"]);
  });

  it("returns only the newest turns, oldest first, and reads no proposals when none were made", async () => {
    hold(1);
    for (let turn = 2; turn <= RELOAD_TURN_LIMIT + 5; turn += 1) {
      store.held.get(ISSUED)!.turns.set(turn, { ...store.held.get(ISSUED)!.turns.get(1)!, turn });
    }
    const body = await (await get(ISSUED.toUpperCase())).json();
    expect(body.turns.map((turn: { turn: number }) => turn.turn)).toEqual(Array.from({ length: RELOAD_TURN_LIMIT }, (_, index) => index + 6));
    expect(person.rpcCalls).toEqual([]);
  });

  it.each([
    ["another person", { ...OWNER, userId: OTHER }],
    ["another ledger actor", { ...OWNER, actorId: OTHER }],
    ["another business", { ...OWNER, businessId: OTHER }],
    ["another venue", { ...OWNER, venueId: OTHER }],
  ])("answers 404 for an id derived for %s, without reading the store", async (_label, owner) => {
    hold(2);
    const foreign = await deriveConversationId(owner, START_KEY);
    const response = await get(foreign);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(UNAVAILABLE);
    expect(store.read).not.toHaveBeenCalled();
  });

  it.each([["a malformed id", "chat-1"], ["an id not derived for anyone", "c0000000-0000-0000-0000-000000000001"]])("answers 404 for %s", async (_label, id) => {
    expect((await get(id)).status).toBe(404);
    expect(store.read).not.toHaveBeenCalled();
  });

  it("answers 404 for a derived id the store does not hold for this scope", async () => {
    expect((await get()).status).toBe(404);
    hold(2, { businessId: FAKE_BUSINESS_A, venueId: OTHER });
    expect((await get()).status).toBe(404);
  });

  it("answers 401 to a signed-out caller before reading the store", async () => {
    signIn(undefined, null);
    expect((await get()).status).toBe(401);
    expect(store.read).not.toHaveBeenCalled();
  });

  it("answers 503 when the store faults", async () => {
    store.read.mockRejectedValueOnce(new ConversationStoreFault("conversation_unavailable"));
    expect((await get()).status).toBe(503);
  });
});

describe("a count turn, proposed through the turn route and reloaded", () => {
  const STOCK_READ = { name: "stock_on_hand", description: "Synthetic stock read.", inputJsonSchema: { type: "object" } };
  const ITEMS = [{ kind: "bottle", bottleId: BOTTLE, countedRemainingMl: 400 }, { kind: "sealed", lotId: LOT, custodyLocationId: PLACE, countedPackages: 3 }];
  const counter = (): TurnContext => {
    const base = placedContext();
    return { ...base, actor: { ...base.actor, capabilities: ["can_count", "can_view_catalog"] }, screen: { route: "/pilot/count" } };
  };

  it("reloads the stored count wording with the status the by-kind read returns, through the real adapter and domain code", async () => {
    type ProposeArgs = { p_id: string; p_business_id: string; p_venue_id: string; p_payload: { operationKey: string } };
    const agent = { rpc: vi.fn(async (_name: string, args: ProposeArgs) => ({ error: null,
      data: countProposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id, operationKey: args.p_payload.operationKey }) })) };
    transportClientMock.mockResolvedValue(agent);
    resolveAssistantMock.mockReturnValue({ buildContext: async () => counter(),
      model: scriptedModel([{ kind: "tool", callId: "c1", name: STOCK_READ.name, input: {} }, { kind: "propose", intent: { kind: "count.commit", items: ITEMS } }]),
      tools: toolsRunning(() => ({ data: { evidenceIds: [`bottle:${BOTTLE}`, `stock_lot:${LOT}@${PLACE}`] }, evidence: [], truncated: false }), () => [STOCK_READ]) });
    const asked = await (await POST(new Request("http://127.0.0.1:3140/api/pilot/agent/turn", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...FIRST_TURN, message: "Count the reserve on the shelf." }) }))).json();
    const { proposalId } = await deriveTurnIdentity(counter());
    expect(asked.result).toMatchObject({ kind: "proposal", proposal: { kind: "count.commit", id: proposalId } });

    signIn(async () => (person.rpcCalls.at(-1)?.name === "pilot_agent_list_proposals_by_kind"
      ? { data: [proposalView({ id: PROPOSAL }), countProposalSummary({ id: proposalId, status: "executed" })], error: null }
      : { data: [proposalView({ id: PROPOSAL })], error: null }));
    const response = await get();
    expect(response.status).toBe(200);
    expect((await response.json()).turns).toEqual([{ turn: 1, status: "answered", personText: "Count the reserve on the shelf.",
      replyText: "Here’s a count of 1 open bottle and sealed stock to check. Nothing in stock changes until you confirm it.",
      resultKind: "proposal", proposalId, proposalStatus: "executed", proposalUndoState: "not_undone" }]);
    expect(person.rpcCalls).toEqual([
      { name: "pilot_agent_list_proposals", args: { p_tenant_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1 } },
      { name: "pilot_agent_list_proposals_by_kind", args: { p_tenant_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1, p_kinds: ["count.commit"] } },
    ]);
  });
});

describe("DELETE /api/pilot/agent/conversations/[id]: forget", () => {
  it("forgets the caller's conversation and its turns, touching no proposal", async () => {
    hold(3);
    const response = await remove();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ scope: SCOPE, conversation: { id: ISSUED }, forgotten: true });
    expect(store.forget).toHaveBeenCalledWith(SCOPE, ISSUED);
    expect(store.held.has(ISSUED)).toBe(false);
    expect(person.rpcCalls).toEqual([]);
    expect((await get()).status).toBe(404);
  });

  it("answers forgotten: false when there is nothing left to forget", async () => {
    expect(await (await remove()).json()).toMatchObject({ forgotten: false });
  });

  it.each([
    ["another person", { ...OWNER, userId: OTHER }],
    ["another ledger actor", { ...OWNER, actorId: OTHER }],
    ["another venue", { ...OWNER, venueId: OTHER }],
  ])("answers 404 for an id derived for %s and forgets nothing", async (_label, owner) => {
    hold(2);
    expect((await remove(await deriveConversationId(owner, START_KEY))).status).toBe(404);
    expect(store.forget).not.toHaveBeenCalled();
    expect(store.held.has(ISSUED)).toBe(true);
  });

  it("answers 401 to a signed-out caller and forgets nothing", async () => {
    hold(2);
    signIn(undefined, null);
    expect((await remove()).status).toBe(401);
    expect(store.held.has(ISSUED)).toBe(true);
  });

  it("answers 503 when the store faults", async () => {
    store.forget.mockRejectedValueOnce(new ConversationStoreFault("conversation_unavailable"));
    expect((await remove()).status).toBe(503);
  });
});

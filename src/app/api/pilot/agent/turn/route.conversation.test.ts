import { beforeEach, describe, expect, it, vi } from "vitest";

import { proposalView } from "@/domains/agents/proposal-view.test-helper";
import { deriveConversationId } from "@/domains/agents/conversation";
import { APPROVAL, PACKAGE, fakeTools, scriptedModel } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore, type MemoryConversationStore } from "./conversation-store.test-helper";
import { FIRST_TURN, ISSUED, OWNER, START_KEY, placedContext } from "./turn-route.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
const resolveAssistantMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
vi.mock("./assistant", () => ({ resolveTurnAssistant: resolveAssistantMock }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import { POST } from "./route";

const post = (body: unknown) => new Request("http://127.0.0.1:3140/api/pilot/agent/turn", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const SIX = { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" };
const OTHER = "90000000-0000-4000-8000-000000000009";
const later = (conversationId: string, turn = 2) => ({ ...FIRST_TURN, startKey: undefined, conversationId, turn });

/** The propose RPC as the database replays it: one row per proposal id, the first one returned again. */
let proposals: Map<string, unknown>;
let build: ReturnType<typeof vi.fn>;
let store: MemoryConversationStore;

/** Each turn looks the wine up before it proposes: a proposal may name only a pair a tool returned in the same turn. */
const LOOKUP = { kind: "tool", callId: "c1", name: "catalog.find", input: { query: "Sample Reserve" } };

function configure(script: unknown[] = [LOOKUP, { kind: "propose", intent: SIX }]) {
  build = vi.fn(async (request: { conversation: { turn: number } }) => placedContext(request.conversation.turn));
  resolveAssistantMock.mockImplementation(() => ({ model: scriptedModel(script), tools: fakeTools(), buildContext: build }));
}

beforeEach(() => {
  vi.clearAllMocks();
  store = resetConversationStore();
  proposals = new Map();
  createClientMock.mockResolvedValue(fakeScopeClient());
  transportClientMock.mockResolvedValue({ rpc: vi.fn(async (_name: string, args: { p_id: string; p_business_id: string; p_venue_id: string; p_payload: { operationKey: string } }) => {
    if (!proposals.has(args.p_id)) {
      proposals.set(args.p_id, proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id, operationKey: args.p_payload.operationKey }));
    }
    return { data: proposals.get(args.p_id), error: null };
  }) });
  configure();
});

describe("POST /api/pilot/agent/turn: derived, owner-bound, stored conversations", () => {
  it("derives the conversation id on the first turn and returns it", async () => {
    const response = await POST(post(FIRST_TURN));
    expect(response.status).toBe(200);
    expect((await response.json()).conversation).toEqual({ id: ISSUED, turn: 1 });
    expect(build).toHaveBeenCalledWith(expect.objectContaining({ conversation: { id: ISSUED, turn: 1 } }));
  });

  it("gives a retried first turn the same conversation and the stored proposal, without building again", async () => {
    const first = await (await POST(post(FIRST_TURN))).json();
    const retry = await (await POST(post(FIRST_TURN))).json();
    expect(retry.conversation).toEqual(first.conversation);
    expect(retry).toMatchObject({ replay: true, turn: { turn: 1, proposalId: first.result.proposal.id } });
    expect(build).toHaveBeenCalledTimes(1);
    expect(proposals.size).toBe(1);
  });

  it("replays a later turn to the stored proposal, and gives the next turn its own", async () => {
    expect((await POST(post(FIRST_TURN))).status).toBe(200);
    const two = await (await POST(post(later(ISSUED, 2)))).json();
    const again = await (await POST(post(later(ISSUED.toUpperCase(), 2)))).json();
    const three = await (await POST(post(later(ISSUED, 3)))).json();
    expect(again).toMatchObject({ replay: true, conversation: { id: ISSUED, turn: 2 }, turn: { proposalId: two.result.proposal.id } });
    expect(three.result.proposal.id).not.toBe(two.result.proposal.id);
    expect(build).toHaveBeenCalledTimes(3);
    expect(proposals.size).toBe(3);
  });

  it("refuses a later turn of a conversation that was never started", async () => {
    const response = await POST(post(later(ISSUED, 2)));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ message: "This conversation is not available here. Start a new conversation." });
    expect(build).not.toHaveBeenCalled();
  });

  it.each([
    ["another person", { ...OWNER, userId: OTHER }],
    ["another ledger actor", { ...OWNER, actorId: OTHER }],
    ["another business", { ...OWNER, businessId: OTHER }],
    ["another venue", { ...OWNER, venueId: OTHER }],
  ])("answers 409 for an id derived for %s, before any context is built or proposal sent", async (_label, owner) => {
    const foreign = await deriveConversationId(owner, START_KEY);
    const response = await POST(post(later(foreign)));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ message: "This conversation is not available here. Start a new conversation." });
    expect(build).not.toHaveBeenCalled();
    expect(store.begin).not.toHaveBeenCalled();
    expect(transportClientMock).not.toHaveBeenCalled();
  });

  it("answers 409 for a conversation id not derived for this owner", async () => {
    expect((await POST(post(later("c0000000-0000-0000-0000-000000000001")))).status).toBe(409);
    expect(build).not.toHaveBeenCalled();
  });

  it("passes the context resolver's own refusal through unchanged", async () => {
    build = vi.fn(async () => Response.json({ message: "Pilot access is not assigned." }, { status: 403 }));
    resolveAssistantMock.mockImplementation(() => ({ model: scriptedModel([{ kind: "say", text: "Hi." }]), tools: fakeTools(), buildContext: build }));
    expect((await POST(post(FIRST_TURN))).status).toBe(403);
    expect(transportClientMock).not.toHaveBeenCalled();
    expect(store.held.get(ISSUED)!.turns.get(1)).toMatchObject({ status: "failed", replyText: null, resultKind: null });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLE, LOT, PLACE, countProposalView } from "@/domains/agents/proposal-view.test-helper";
import { deriveTurnIdentity, type TurnContext } from "@/domains/agents/conversation";
import { scriptedModel, toolsRunning } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { FAKE_BUSINESS_A, FAKE_VENUE_A1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore } from "./conversation-store.test-helper";
import { FIRST_TURN, ISSUED, placedContext } from "./turn-route.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
const resolveAssistantMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
vi.mock("./assistant", () => ({ resolveTurnAssistant: resolveAssistantMock }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import { POST } from "./route";

/**
 * The live turn route can propose an exact count (0172): it hands `runTurn` a
 * writer with `proposeCount`, built lazily on the person's session with the
 * propose-only transport. Without it a count turn fails closed as
 * `proposal_unavailable` (see propose-count-step.ts).
 */
const post = (body: unknown) => new Request("http://127.0.0.1:3140/api/pilot/agent/turn", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const ASK = { ...FIRST_TURN, message: "Count the reserve on the shelf." };
const COUNTER = ["can_count", "can_view_catalog"];
const counter = (): TurnContext => {
  const base = placedContext();
  return { ...base, actor: { ...base.actor, capabilities: COUNTER }, screen: { route: "/pilot/count" } };
};

/** A stock read that cites one open bottle and one sealed lot at its place; its input names neither. Only the stock read is a count basis. */
const STOCK_READ = { name: "stock_on_hand", description: "Synthetic stock read.", inputJsonSchema: { type: "object" } };
const stockRead = () => toolsRunning(() => ({
  data: { evidenceIds: [`bottle:${BOTTLE}`, `stock_lot:${LOT}@${PLACE}`] }, evidence: [], truncated: false }), () => [STOCK_READ]);
const READ = { kind: "tool", callId: "c1", name: STOCK_READ.name, input: {} };
const ITEMS = [{ kind: "bottle", bottleId: BOTTLE, countedRemainingMl: 400 }, { kind: "sealed", lotId: LOT, custodyLocationId: PLACE, countedPackages: 3 }];
const COUNT = { kind: "propose", intent: { kind: "count.commit", items: ITEMS } };

type ProposeArgs = { p_id: string; p_business_id: string; p_venue_id: string; p_kind: string; p_payload: { operationKey: string } };

let person: ReturnType<typeof fakeScopeClient>;
let agent: { rpc: ReturnType<typeof vi.fn>; transport?: typeof fetch };

beforeEach(() => {
  vi.clearAllMocks();
  resetConversationStore();
  person = fakeScopeClient();
  createClientMock.mockResolvedValue(person);
  agent = { rpc: vi.fn(async (_name: string, args: ProposeArgs) => ({
    data: countProposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id, operationKey: args.p_payload.operationKey }),
    error: null })) };
  transportClientMock.mockImplementation(async (transport: typeof fetch) => { agent.transport = transport; return agent; });
  resolveAssistantMock.mockReturnValue({ model: scriptedModel([READ, COUNT]), tools: stockRead(), buildContext: async () => counter() });
});

describe("POST /api/pilot/agent/turn: an exact count", () => {
  it("reaches the propose-only count writer and answers with the stored pending count", async () => {
    const response = await POST(post(ASK));
    expect(response.status).toBe(200);
    const body = await response.json();
    const identity = await deriveTurnIdentity(counter());
    expect(body.result).toMatchObject({ kind: "proposal", proposal: { kind: "count.commit", id: identity.proposalId, status: "pending" } });
    expect(body.message).toBe("I proposed an exact count of 2 items (1 open bottle, 1 sealed lot). Nothing in stock changes until you confirm it.");
    expect(body.conversation).toEqual({ id: ISSUED, turn: 1 });
    expect(person.rpcCalls).toEqual([]);
    expect(transportClientMock).toHaveBeenCalledTimes(1);
    expect(agent.rpc).toHaveBeenCalledTimes(1);
    expect(agent.rpc).toHaveBeenCalledWith("pilot_agent_propose", { p_business_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1, p_id: identity.proposalId,
      p_kind: "count.commit", p_proposer: "agent", p_agent_role: "count_agent", p_payload: { operationKey: identity.operationKey, items: ITEMS } });
    await expect(agent.transport!("http://127.0.0.1:58321/rest/v1/rpc/pilot_agent_confirm", { method: "POST" })).rejects.toThrow("proposal_only_transport_refused");
  });

  it("stores the count turn as answered and replays it without a second write", async () => {
    const first = await (await POST(post(ASK))).json();
    const replay = await (await POST(post(ASK))).json();
    expect(replay).toMatchObject({ replay: true, message: first.message,
      turn: { turn: 1, status: "answered", resultKind: "proposal", proposalId: first.result.proposal.id, replyText: first.message } });
    expect(agent.rpc).toHaveBeenCalledTimes(1);
  });

  it("refuses a count for a person who may not count, and builds no writer", async () => {
    resolveAssistantMock.mockReturnValue({ model: scriptedModel([READ, COUNT]), tools: stockRead(),
      buildContext: async () => ({ ...counter(), actor: { ...counter().actor, capabilities: ["can_view_catalog"] } }) });
    expect(await (await POST(post(ASK))).json()).toMatchObject({ result: { kind: "refused", reason: "capability_missing" } });
    expect(transportClientMock).not.toHaveBeenCalled();
  });
});

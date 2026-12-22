import { beforeEach, describe, expect, it, vi } from "vitest";

import { executedResult, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { deriveTurnIdentity, type TurnContext } from "@/domains/agents/conversation";
import { APPROVAL, PACKAGE, fakeTools, scriptedModel } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { FAKE_ACTOR, FAKE_BUSINESS_A, FAKE_USER, FAKE_VENUE_A1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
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
import { POST as CONFIRM } from "../proposals/confirm/route";
import { POST as UNDO } from "../proposals/undo/route";

const BASE = "http://127.0.0.1:3140/api/pilot/agent";
const post = (path: string, body: unknown) => new Request(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const ASK = FIRST_TURN;
const UNDO_KEY = "61000000-0000-0000-0000-000000000001";
const SIX = { kind: "receive.commit", approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" };
const placed = (overrides: Partial<TurnContext> = {}): TurnContext => ({ ...placedContext(), ...overrides });

let person: ReturnType<typeof fakeScopeClient>;
let agent: { rpc: ReturnType<typeof vi.fn>; transport?: typeof fetch };

beforeEach(() => {
  vi.clearAllMocks();
  resetConversationStore();
  resolveAssistantMock.mockReturnValue(null);
  person = fakeScopeClient();
  createClientMock.mockResolvedValue(person);
  agent = { rpc: vi.fn(async (_name: string, args: { p_id: string; p_business_id: string; p_venue_id: string; p_payload: { operationKey: string; packageCount: string } }) => ({
    data: proposalView({ id: args.p_id, businessId: args.p_business_id, venueId: args.p_venue_id, operationKey: args.p_payload.operationKey,
      summary: { ...proposalView().summary, packageCount: args.p_payload.packageCount } }), error: null })) };
  transportClientMock.mockImplementation(async (transport: typeof fetch) => { agent.transport = transport; return agent; });
});

describe("POST /api/pilot/agent/turn", () => {
  it("answers 401 to a signed-out caller before reading the body or the assistant", async () => {
    person = fakeScopeClient({ user: null });
    createClientMock.mockResolvedValue(person);
    expect((await POST(post("/turn", ASK))).status).toBe(401);
    expect(resolveAssistantMock).not.toHaveBeenCalled();
    expect(person.rpcCalls).toEqual([]);
  });

  it.each([
    ["a missing message", { ...ASK, message: undefined }],
    ["a blank message", { ...ASK, message: "   " }],
    ["a turn of zero", { ...ASK, turn: 0 }],
    ["a non-uuid start key", { ...ASK, startKey: "chat-1" }],
    ["a non-uuid conversation", { ...ASK, startKey: undefined, conversationId: "chat-1" }],
    ["both a start key and a conversation id", { ...ASK, conversationId: ISSUED }],
    ["neither a start key nor a conversation id", { ...ASK, startKey: undefined }],
    ["a start key after the first turn", { ...ASK, turn: 2 }],
    ["tool output in history", { ...ASK, history: [{ role: "tool", text: "{\"data\":{}}" }] }],
    ["a scope in the body", { ...ASK, venueId: FAKE_VENUE_A1 }],
    ["a missing screen", { ...ASK, screen: undefined }],
  ])("answers 400 for %s", async (_label, body) => {
    const response = await POST(post("/turn", body));
    expect(response.status).toBe(400);
    expect(resolveAssistantMock).not.toHaveBeenCalled();
  });

  it("answers 503 while the assistant is not configured, and builds no writer", async () => {
    const response = await POST(post("/turn", ASK));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: "The assistant is not configured." });
    expect(transportClientMock).not.toHaveBeenCalled();
  });

  it("ships configured: the real factory composes an assistant on the scripted model", async () => {
    const actual = await vi.importActual<typeof import("./assistant")>("./assistant");
    const assistant = actual.resolveTurnAssistant(person as never);
    expect(assistant).not.toBeNull();
    expect(await assistant!.model.next({ context: placed(), messages: [], tools: [] })).toEqual({ kind: "say", text: actual.OFFLINE_MODEL_TEXT });
  });

  it("accepts the largest valid body within the read cap", async () => {
    const body = { ...ASK, message: "\u20ac".repeat(4000) };
    expect((await POST(post("/turn", body))).status).toBe(503);
  });

  it("fails closed when the built context does not match the resolved venue or person", async () => {
    const wrongVenue = { ...placed(), place: { businessId: FAKE_BUSINESS_A, venueId: "20000000-0000-0000-0000-000000000002", timezone: "UTC" } };
    resolveAssistantMock.mockReturnValue({ model: scriptedModel([{ kind: "propose", intent: SIX }]), tools: fakeTools(), buildContext: async () => wrongVenue });
    expect((await POST(post("/turn", ASK))).status).toBe(503);
    expect(transportClientMock).not.toHaveBeenCalled();
  });

  it("ask, proposal, confirm, undo: the whole path through the existing proposal routes", async () => {
    const buildContext = vi.fn(async () => placed());
    resolveAssistantMock.mockReturnValue({ model: scriptedModel([{ kind: "tool", callId: "c1", name: "catalog.find", input: {} }, { kind: "propose", intent: SIX }]),
      tools: fakeTools(), buildContext });

    const response = await POST(post("/turn", ASK));
    expect(response.status).toBe(200);
    const body = await response.json();
    const identity = await deriveTurnIdentity(placed());
    expect(body.result.kind).toBe("proposal");
    expect(body.result.proposal).toMatchObject({ id: identity.proposalId, status: "pending" });
    expect(body.message).toBe("Here’s a delivery of 6 bottles of Sample Reserve 2019 to check. Nothing is in stock until you confirm it.");
    expect(buildContext).toHaveBeenCalledWith(expect.objectContaining({
      pilot: expect.objectContaining({ actorUserId: FAKE_USER, actorId: FAKE_ACTOR, context: expect.objectContaining({ businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 }) }),
      conversation: { id: ISSUED, turn: 1 }, screen: { route: "/pilot/today" } }));
    expect(body.conversation).toEqual({ id: ISSUED, turn: 1 });
    expect(person.rpcCalls).toEqual([]);
    expect(agent.rpc).toHaveBeenCalledWith("pilot_agent_propose", { p_business_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1, p_id: identity.proposalId,
      p_kind: "receive.commit", p_proposer: "agent", p_agent_role: "receiving",
      p_payload: { approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6", operationKey: identity.operationKey } });
    await expect(agent.transport!("http://127.0.0.1:58321/rest/v1/rpc/pilot_agent_confirm", { method: "POST" })).rejects.toThrow("proposal_only_transport_refused");

    const pending = body.result.proposal;
    const executed = { ...pending, status: "executed", undoEligible: true, canUndo: true, result: executedResult() };
    person = fakeScopeClient({ rpc: { data: executed, error: null } });
    createClientMock.mockResolvedValue(person);
    const confirmed = await CONFIRM(post("/proposals/confirm", { proposalId: pending.id, digest: pending.digest }));
    expect(confirmed.status).toBe(200);
    expect(person.rpcCalls[0]).toMatchObject({ name: "pilot_agent_confirm", args: expect.objectContaining({ p_id: identity.proposalId, p_digest: pending.digest }) });

    person = fakeScopeClient({ rpc: { data: { ...executed, undoState: "undone", undoEligible: false, canUndo: false, undoResult: executedResult("reverse") }, error: null } });
    createClientMock.mockResolvedValue(person);
    const undone = await UNDO(post("/proposals/undo", { proposalId: pending.id, digest: pending.digest, undoKey: UNDO_KEY, reason: "Miscount" }));
    expect(undone.status).toBe(200);
    expect((await undone.json()).proposal.undoState).toBe("undone");
  });

  it("returns a plain answer without building a writer", async () => {
    resolveAssistantMock.mockReturnValue({ model: scriptedModel([{ kind: "say", text: "Six bottles are on the open delivery." }]), tools: fakeTools(), buildContext: async () => placed() });
    const response = await POST(post("/turn", ASK));
    expect(await response.json()).toMatchObject({ result: { kind: "answer", text: "Six bottles are on the open delivery." } });
    expect(transportClientMock).not.toHaveBeenCalled();
  });

  it("serializes a tool-backed answer with its evidence groups and the trimmed flag", async () => {
    resolveAssistantMock.mockReturnValue({ model: scriptedModel([{ kind: "tool", callId: "c1", name: "catalog.find", input: {} },
      { kind: "say", text: "Six bottles of Sample Reserve 2019 are on the open delivery." }]), tools: fakeTools(), buildContext: async () => placed() });
    const response = await POST(post("/turn", ASK));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result).toEqual({ kind: "answer", text: "Six bottles of Sample Reserve 2019 are on the open delivery.", grounded: true, refusals: [], evidenceTrimmed: false,
      evidence: [{ callId: "c1", tool: "catalog.find", observed: 1, dropped: 0, trimmed: false,
        refs: [{ kind: "package", id: PACKAGE, label: "Sample Reserve 2019, 750 ml", asOf: "2026-12-01T10:00:00Z" }] }],
      reads: [{ callId: "c1", tool: "catalog.find", read: "rows", truncated: false }], readState: "rows" });
    expect(body.message).toBe("Six bottles of Sample Reserve 2019 are on the open delivery.");
    expect(transportClientMock).not.toHaveBeenCalled();
  });

  it("refuses a proposal for a person without the receiving capability", async () => {
    resolveAssistantMock.mockReturnValue({ model: scriptedModel([{ kind: "propose", intent: SIX }]), tools: fakeTools(),
      buildContext: async () => ({ ...placed(), actor: { ...placed().actor, capabilities: [] } }) });
    const response = await POST(post("/turn", ASK));
    expect(await response.json()).toMatchObject({ result: { kind: "refused", reason: "capability_missing" } });
    expect(transportClientMock).not.toHaveBeenCalled();
  });
});

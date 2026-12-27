import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_ALLOWED_DATA_CLASSES,
  PROPOSE_TOOL_NAME,
  type ProviderPolicyPort,
  type ServerProviderConfig,
} from "@/adapters/llm/pilot-model";
import { deriveConversationId, deriveTurnIdentity, type TurnContext } from "@/domains/agents/conversation";
import { APPROVAL, PACKAGE, fakeTools, turnContext } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { proposalView } from "@/domains/agents/proposal-view.test-helper";
import {
  FAKE_ACTOR,
  FAKE_BUSINESS_A,
  FAKE_BUSINESS_B,
  FAKE_USER,
  FAKE_VENUE_B1,
  fakeScopeClient,
  fakeVenueGrant,
} from "@/test/fixtures/pilot-scope-client";
import { resetConversationStore } from "./conversation-store.test-helper";
import { FIRST_TURN, ISSUED, placedContext, readSampleNames } from "./turn-route.test-helper";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
const resolveAssistantMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));
vi.mock("./assistant", () => ({ resolveTurnAssistant: resolveAssistantMock }));
vi.mock("@/adapters/agents/conversation-store", async (importOriginal) =>
  (await import("./conversation-store.test-helper")).mockedStoreModule(importOriginal as never));

import { POST } from "./route";

const BASE = "http://127.0.0.1:3140/api/pilot/agent/turn";
const postTurn = (body: unknown, query = "") => new Request(`${BASE}${query}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json" },
});

const originalAgentModel = process.env.TERROIR_AGENT_MODEL;
let person: ReturnType<typeof fakeScopeClient>;
let agent: { rpc: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.clearAllMocks();
  resetConversationStore();
  process.env.TERROIR_AGENT_MODEL = "live";
  person = fakeScopeClient();
  createClientMock.mockResolvedValue(person);
  agent = {
    rpc: vi.fn(async (_name: string, args: { p_id: string; p_business_id: string; p_venue_id: string; p_payload: { operationKey: string; packageCount: string } }) => ({
      data: proposalView({
        id: args.p_id,
        businessId: args.p_business_id,
        venueId: args.p_venue_id,
        operationKey: args.p_payload.operationKey,
        summary: { ...proposalView().summary, packageCount: args.p_payload.packageCount },
      }),
      error: null,
    })),
  };
  transportClientMock.mockResolvedValue(agent);
});

afterEach(() => {
  if (originalAgentModel === undefined) delete process.env.TERROIR_AGENT_MODEL;
  else process.env.TERROIR_AGENT_MODEL = originalAgentModel;
});

describe("POST /api/pilot/agent/turn with live provider model", () => {
  it("runs a live Anthropic multi-step turn through the route with ref redaction and proposal creation", async () => {
    const actual = await vi.importActual<typeof import("./assistant")>("./assistant");
    const outboundBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = vi.fn(async (url, init) => {
      expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
      outboundBodies.push(JSON.parse(String(init?.body)));
      if (outboundBodies.length === 1) {
        return jsonResponse({ content: [{ type: "tool_use", id: "ant-1", name: "catalog.find", input: {} }] });
      }
      return jsonResponse({
        content: [{
          type: "tool_use",
          id: "ant-2",
          name: PROPOSE_TOOL_NAME,
          input: { intent: { kind: "receive.commit", approvalId: "ref_1", packageId: "ref_2", packageCount: "6", sourceRef: "DEL-6" } },
        }],
      });
    });

    const config: ServerProviderConfig = { provider: "anthropic", model: "claude-3-5-sonnet", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-route-test" };
    const policyPort: ProviderPolicyPort = {
      check: async () => ({
        allowed: true, provider: "anthropic", model: config.model, consentRevision: "c-1",
        allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES, maxOutboundChars: 12_000, deadlineMs: 5_000, budgetRemainingCents: 50,
        reserveSpend: () => true,
      }),
    };

    const baseTools = fakeTools();
    const tools = {
      list: baseTools.list,
      run: async () => ({
        data: { approvalId: APPROVAL, packageId: PACKAGE, unitCost: 42, costCents: 4200, wine: "Sample Reserve 2019" },
        evidence: [{ kind: "package" as const, id: PACKAGE, label: "Sample Reserve 2019, 750 ml", asOf: "2026-12-01T10:00:00Z" }],
        truncated: false,
      }),
    };

    resolveAssistantMock.mockImplementation((client) => {
      const built = actual.resolveTurnAssistant(client, { tools, providerConfig: config, policyPort, fetchImpl, readNames: readSampleNames })!;
      // A delivery is offered only to a person who may also look up the wine it names.
      const context = placedContext();
      return { ...built, buildContext: async () => ({ ...context, actor: { ...context.actor, capabilities: ["can_receive", "can_view_catalog"] } }) };
    });

    const response = await POST(postTurn(FIRST_TURN));
    expect(response.status).toBe(200);
    const body = await response.json();
    const identity = await deriveTurnIdentity(placedContext());
    expect(body.result.kind).toBe("proposal");
    expect(body.result.proposal).toMatchObject({ id: identity.proposalId, status: "pending" });
    expect(agent.rpc).toHaveBeenCalledWith("pilot_agent_propose", expect.objectContaining({
      p_payload: expect.objectContaining({ approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-6" }),
    }));
    expect(outboundBodies).toHaveLength(2);
    const wire = JSON.stringify(outboundBodies);
    expect(wire).not.toContain(APPROVAL);
    expect(wire).not.toContain(PACKAGE);
    expect(wire).not.toContain(FAKE_BUSINESS_A);
    expect(wire).not.toContain("unitCost");
    expect(wire).not.toContain("4200");
  });

  it("runs a live OpenAI turn and isolates two tenants sharing the same server process", async () => {
    const actual = await vi.importActual<typeof import("./assistant")>("./assistant");
    const fetchSpy = vi.fn<typeof fetch>(async (url) => {
      expect(String(url)).toBe("https://api.openai.com/v1/chat/completions");
      return jsonResponse({ choices: [{ message: { content: "Tenant A live OpenAI answer." } }] });
    });

    const config: ServerProviderConfig = { provider: "openai", model: "gpt-4o-mini", baseUrl: "https://api.openai.com", apiKey: "sk-oai-route-test" };
    const policyPort: ProviderPolicyPort = {
      check: async (ctx) => ({
        allowed: ctx.place.businessId === FAKE_BUSINESS_A,
        provider: "openai",
        model: config.model,
        consentRevision: ctx.place.businessId === FAKE_BUSINESS_A ? "c-a" : "",
        allowedDataClasses: DEFAULT_ALLOWED_DATA_CLASSES,
        maxOutboundChars: 12_000,
        deadlineMs: 5_000,
        budgetRemainingCents: ctx.place.businessId === FAKE_BUSINESS_A ? 25 : 0,
        reserveSpend: () => ctx.place.businessId === FAKE_BUSINESS_A,
      }),
    };

    const startKeyB = "5b000000-0000-4000-8000-000000000002";
    const convB = await deriveConversationId(
      { userId: FAKE_USER, actorId: FAKE_ACTOR, businessId: FAKE_BUSINESS_B, venueId: FAKE_VENUE_B1 },
      startKeyB,
    );
    const contextB: TurnContext = {
      ...turnContext(),
      actor: { ...turnContext().actor, userId: FAKE_USER, memberId: FAKE_ACTOR },
      place: { businessId: FAKE_BUSINESS_B, venueId: FAKE_VENUE_B1, timezone: "UTC" },
      conversation: { id: convB, turn: 1 },
    };

    // Tenant A request -> allowed live OpenAI call
    resolveAssistantMock.mockImplementation((client) => {
      const built = actual.resolveTurnAssistant(client, { tools: fakeTools(), providerConfig: config, policyPort, fetchImpl: fetchSpy, readNames: readSampleNames })!;
      return { ...built, buildContext: async () => placedContext() };
    });
    const resA = await POST(postTurn({ ...FIRST_TURN, message: "What’s in stock?" }));
    expect(resA.status).toBe(200);
    expect(await resA.json()).toMatchObject({ conversation: { id: ISSUED, turn: 1 }, result: { kind: "answer", text: "Tenant A live OpenAI answer." } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Tenant B request -> denied consent -> zero additional HTTP calls, safe fallback to guided demo
    person = fakeScopeClient({
      grants: { data: [fakeVenueGrant({ tenant_id: FAKE_BUSINESS_B, venue_id: FAKE_VENUE_B1 })], error: null },
      businesses: { data: [{ id: FAKE_BUSINESS_B, name: "Business B" }], error: null },
      venues: { data: [{ id: FAKE_VENUE_B1, business_id: FAKE_BUSINESS_B, name: "Venue B1" }], error: null },
    });
    createClientMock.mockResolvedValue(person);
    resolveAssistantMock.mockImplementation((client) => {
      const built = actual.resolveTurnAssistant(client, { tools: fakeTools(), providerConfig: config, policyPort, fetchImpl: fetchSpy, readNames: readSampleNames })!;
      return { ...built, buildContext: async () => contextB };
    });

    const resB = await POST(postTurn({ startKey: startKeyB, turn: 1, message: "What’s in stock?", screen: { route: "/pilot/today" } }));
    expect(resB.status).toBe(200);
    expect(await resB.json()).toMatchObject({ conversation: { id: convB, turn: 1 }, result: { kind: "answer", text: expect.stringContaining("Looking up wines is not assigned to you here") } });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(transportClientMock).not.toHaveBeenCalled();
  });
});

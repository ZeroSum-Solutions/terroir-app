import { beforeEach, describe, expect, it, vi } from "vitest";

import { APPROVAL, DIGEST, OPERATION, PACKAGE, PROPOSAL, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { FAKE_BUSINESS_A, FAKE_VENUE_A1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));

import { GET, POST } from "./route";
import { POST as CONFIRM } from "./confirm/route";
import { POST as UNDO } from "./undo/route";
import { GET as COST } from "./cost/route";

const BASE = "http://127.0.0.1:3140/api/pilot/agent/proposals";
const view = { ...proposalView(), businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
const post = (path: string, body: unknown) => new Request(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

let person: ReturnType<typeof fakeScopeClient>;
let agent: { rpc: ReturnType<typeof vi.fn>; transport?: typeof fetch };

beforeEach(() => {
  vi.clearAllMocks();
  person = fakeScopeClient({ rpc: { data: view, error: null } });
  createClientMock.mockResolvedValue(person);
  agent = { rpc: vi.fn().mockResolvedValue({ data: view, error: null }) };
  transportClientMock.mockImplementation(async (transport: typeof fetch) => { agent.transport = transport; return agent; });
});

describe("GET /api/pilot/agent/proposals", () => {
  it("lists the resolved venue's proposals", async () => {
    person = fakeScopeClient({ rpc: { data: [view], error: null } });
    createClientMock.mockResolvedValue(person);
    const response = await GET(new Request(BASE));
    expect(response.status).toBe(200);
    expect((await response.json()).proposals).toHaveLength(1);
    expect(person.rpcCalls).toEqual([{ name: "pilot_agent_list_proposals", args: { p_tenant_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1 } }]);
  });

  it("answers 401 without a session and reaches no RPC", async () => {
    person = fakeScopeClient({ user: null });
    createClientMock.mockResolvedValue(person);
    expect((await GET(new Request(BASE))).status).toBe(401);
    expect(person.rpcCalls).toEqual([]);
  });
});

describe("POST /api/pilot/agent/proposals", () => {
  const intent = { kind: "receive.commit", proposalId: PROPOSAL, operationKey: OPERATION, approvalId: APPROVAL, packageId: PACKAGE,
    packageCount: "2", sourceRef: "DEL-1" };

  it("proposes through the proposal-only client, never the person's", async () => {
    const response = await POST(post("", intent));
    expect(response.status).toBe(200);
    expect(person.rpcCalls).toEqual([]);
    expect(agent.rpc).toHaveBeenCalledWith("pilot_agent_propose", expect.objectContaining({ p_proposer: "agent", p_agent_role: "receiving" }));
    await expect(agent.transport!("http://127.0.0.1:58321/rest/v1/rpc/pilot_agent_confirm", { method: "POST" })).rejects.toThrow("proposal_only_transport_refused");
  });

  it("refuses a malformed intent before any client is built", async () => {
    expect((await POST(post("", { ...intent, packageCount: "0" }))).status).toBe(400);
    expect(transportClientMock).not.toHaveBeenCalled();
  });
});

describe("decisions", () => {
  it("maps a changed digest to 409 and a missing grant to 403", async () => {
    person = fakeScopeClient({ rpc: { data: null, error: { code: "22023", message: "AGENT_PROPOSAL_DIGEST_MISMATCH" } } });
    createClientMock.mockResolvedValue(person);
    const mismatch = await CONFIRM(post("/confirm", { proposalId: PROPOSAL, digest: DIGEST }));
    expect(mismatch.status).toBe(409);
    expect((await mismatch.json()).code).toBe("AGENT_PROPOSAL_DIGEST_MISMATCH");
    person = fakeScopeClient({ rpc: { data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } } });
    createClientMock.mockResolvedValue(person);
    expect((await CONFIRM(post("/confirm", { proposalId: PROPOSAL, digest: DIGEST }))).status).toBe(403);
  });

  it("answers 503 for a serialization failure so the person retries", async () => {
    person = fakeScopeClient({ rpc: { data: null, error: { code: "40001", message: "could not serialize access" } } });
    createClientMock.mockResolvedValue(person);
    expect((await CONFIRM(post("/confirm", { proposalId: PROPOSAL, digest: DIGEST }))).status).toBe(503);
  });

  it("sends the retained undo key and reason", async () => {
    const response = await UNDO(post("/undo", { proposalId: PROPOSAL, digest: DIGEST, undoKey: OPERATION, reason: "Miscount" }));
    expect(response.status).toBe(200);
    expect(person.rpcCalls[0]).toEqual({ name: "pilot_agent_undo", args: { p_business_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1,
      p_id: PROPOSAL, p_digest: DIGEST, p_undo_key: OPERATION, p_reason: "Miscount" } });
  });

  it("reads cost only through the cost route, by proposal id", async () => {
    expect((await COST(new Request(`${BASE}/cost?proposalId=nope`))).status).toBe(400);
    person = fakeScopeClient({ rpc: { data: { version: 1, id: PROPOSAL, cost: { costMinor: "1250", currency: "EUR", basis: "per_package" } }, error: null } });
    createClientMock.mockResolvedValue(person);
    const response = await COST(new Request(`${BASE}/cost?proposalId=${PROPOSAL}`));
    expect(response.status).toBe(200);
    expect(person.rpcCalls[0].name).toBe("pilot_agent_read_proposal_cost");
  });
});

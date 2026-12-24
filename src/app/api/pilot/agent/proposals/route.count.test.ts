import { beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLE, DIGEST, OPERATION, PROPOSAL, countProposalSummary, countProposalView, countResult } from "@/domains/agents/proposal-view.test-helper";
import { FAKE_BUSINESS_A, FAKE_VENUE_A1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";

const createClientMock = vi.hoisted(() => vi.fn());
const transportClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock, createClientWithTransport: transportClientMock }));
vi.mock("@/lib/supabase/config", () => ({ requireSupabasePublicConfig: () => ({ url: "http://127.0.0.1:58321", publishableKey: "test" }) }));

import { GET, POST } from "./route";
import { POST as CONFIRM } from "./confirm/route";
import { POST as REJECT } from "./reject/route";
import { POST as UNDO } from "./undo/route";

const BASE = "http://127.0.0.1:3140/api/pilot/agent/proposals";
const scoped = <T extends object>(row: T) => ({ ...row, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 });
const view = scoped(countProposalView());
const post = (path: string, body: unknown) => new Request(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const answer = (data: unknown, error: unknown = null) => {
  person = fakeScopeClient({ rpc: { data, error } });
  createClientMock.mockResolvedValue(person);
};

let person: ReturnType<typeof fakeScopeClient>;
let agent: { rpc: ReturnType<typeof vi.fn>; transport?: typeof fetch };

beforeEach(() => {
  vi.clearAllMocks();
  answer(view);
  agent = { rpc: vi.fn().mockResolvedValue({ data: view, error: null }) };
  transportClientMock.mockImplementation(async (transport: typeof fetch) => { agent.transport = transport; return agent; });
});

describe("count proposals over HTTP", () => {
  it("keeps the unfiltered list receiving-only and lists counts only through the kind filter", async () => {
    answer([scoped(countProposalSummary())]);
    const listed = await GET(new Request(`${BASE}?kind=count.commit`));
    expect(listed.status).toBe(200);
    expect((await listed.json()).proposals).toHaveLength(1);
    expect(person.rpcCalls).toEqual([{ name: "pilot_agent_list_proposals_by_kind",
      args: { p_tenant_id: FAKE_BUSINESS_A, p_venue_id: FAKE_VENUE_A1, p_kinds: ["count.commit"] } }]);
    answer([scoped(countProposalSummary())]);
    const plain = await GET(new Request(BASE));
    expect((await plain.json()).proposals).toEqual([]);
    expect(person.rpcCalls[0].name).toBe("pilot_agent_list_proposals");
  });

  it("reads one proposal with its basis, and refuses an unknown kind or a malformed id", async () => {
    const response = await GET(new Request(`${BASE}?proposalId=${PROPOSAL}`));
    expect((await response.json()).proposal.items).toHaveLength(2);
    expect(person.rpcCalls[0].name).toBe("pilot_agent_view_proposal");
    expect((await GET(new Request(`${BASE}?kind=stock.future`))).status).toBe(400);
    expect((await GET(new Request(`${BASE}?proposalId=nope`))).status).toBe(400);
    expect((await GET(new Request(`${BASE}?kind=count.commit&proposalId=${PROPOSAL}`))).status).toBe(400);
  });

  it("proposes a count through the proposal-only client, as the count role", async () => {
    const intent = { kind: "count.commit", proposalId: PROPOSAL, operationKey: OPERATION, items: [{ kind: "bottle", bottleId: BOTTLE, countedRemainingMl: 400 }] };
    const response = await POST(post("", intent));
    expect(response.status).toBe(200);
    expect(person.rpcCalls).toEqual([]);
    expect(agent.rpc).toHaveBeenCalledWith("pilot_agent_propose", expect.objectContaining({ p_kind: "count.commit", p_agent_role: "count_agent" }));
    expect((await POST(post("", { ...intent, items: [] }))).status).toBe(400);
  });

  it("confirms, rejects and undoes a count and returns its view, never a 503", async () => {
    answer(scoped(countProposalView({ status: "executed", result: countResult() })));
    const confirmed = await CONFIRM(post("/confirm", { proposalId: PROPOSAL, digest: DIGEST }));
    expect(confirmed.status).toBe(200);
    expect((await confirmed.json()).proposal.result.commitOperationKey).toBe(OPERATION);
    answer(scoped(countProposalView({ status: "rejected" })));
    expect((await REJECT(post("/reject", { proposalId: PROPOSAL, digest: DIGEST, reason: "Wrong shelf" }))).status).toBe(200);
    answer(scoped(countProposalView({ status: "executed", undoState: "undone", result: countResult(), undoResult: countResult() })));
    expect((await UNDO(post("/undo", { proposalId: PROPOSAL, digest: DIGEST, undoKey: OPERATION, reason: "Miscount" }))).status).toBe(200);
  });

  it("answers a blocked count undo as a refusal with a plain sentence", async () => {
    answer(null, { code: "22023", message: "AGENT_COUNT_UNDO_UNAVAILABLE" });
    const response = await UNDO(post("/undo", { proposalId: PROPOSAL, digest: DIGEST, undoKey: OPERATION, reason: "Miscount" }));
    expect(response.status).toBe(409);
    expect((await response.json()).message).toMatch(/Stock or counts changed after the count/);
  });

  it("answers an undo of a count that never ran with the count's own refusal", async () => {
    answer(null, { code: "23505", message: "AGENT_COUNT_NOT_EXECUTED" });
    const response = await UNDO(post("/undo", { proposalId: PROPOSAL, digest: DIGEST, undoKey: OPERATION, reason: "Miscount" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: "AGENT_COUNT_NOT_EXECUTED", message: "Only a confirmed count can be undone." });
  });

  it("answers a writer's permission refusal during a count undo as the permission refusal", async () => {
    answer(null, { code: "42501", message: "STOCK_PERMISSION_DENIED" });
    const response = await UNDO(post("/undo", { proposalId: PROPOSAL, digest: DIGEST, undoKey: OPERATION, reason: "Miscount" }));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("STOCK_PERMISSION_DENIED");
  });

  it("returns how many rows of another kind the count list skipped", async () => {
    answer([scoped(countProposalSummary()), { kind: "stock.future" }]);
    const body = await (await GET(new Request(`${BASE}?kind=count.commit`))).json();
    expect(body.proposals).toHaveLength(1);
    expect(body.skipped).toBe(1);
  });
});

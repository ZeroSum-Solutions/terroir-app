import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeScopeClient, fakeVenueGrant, FAKE_USER, FAKE_BUSINESS_A, FAKE_VENUE_A1 } from "@/test/fixtures/pilot-scope-client";
import { upgradeCostDraft } from "@/domains/pilot/receiving/cost-contract";
const create = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: create }));
import { GET, POST } from "./route";
const id = "10000000-0000-4000-8000-000000000010";
const scope = { actorUserId: FAKE_USER, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
const draft = { ...upgradeCostDraft({ version: 1, scope, query: "Wine", packageCount: "1", sourceRef: "ref", attempt: null }, "USD"), costAmount: "123.45" };
const record = { version: 1, id, revision: 1, state: "draft", scope, draft, submission: null };
const url = `http://localhost/api/pilot/receiving/cost-draft?businessId=${scope.businessId}&venueId=${scope.venueId}`;
const request = (body: unknown) => new Request(url, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const grants = { data: [fakeVenueGrant({ enter_cost: true, view_cost: true })], error: null };
beforeEach(() => vi.resetAllMocks());
describe("private receiving cost route", () => {
  it("reads only the authenticated scoped private RPC and emits no-store", async () => {
    const fake = fakeScopeClient({ grants, rpc: { data: record, error: null } }); create.mockResolvedValue(fake);
    const result = await GET(new Request(url + `&id=${id}`)); expect(result.status).toBe(200); expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toEqual({ scope, record });
    expect(fake.rpcCalls).toEqual([{ name: "pilot_read_receiving_cost_draft", args: { p_business_id: scope.businessId, p_venue_id: scope.venueId, p_id: id } }]);
  });
  it("preserves the versioned private review only through the bounded write RPC", async () => {
    const fake = fakeScopeClient({ grants, rpc: { data: record, error: null } }); create.mockResolvedValue(fake);
    expect((await POST(request({ action: "save", id, expectedRevision: 0, draft }))).status).toBe(200);
    expect(fake.rpcCalls[0].args).toMatchObject({ p_action: "save", p_expected_revision: 0, p_value: draft });
    expect((await POST(request({ action: "save", id, expectedRevision: 0, draft: { ...draft, scope: { ...scope, actorUserId: id } } }))).status).toBe(400);
    const large = request({ action: "save", id, expectedRevision: 0, draft, padding: "x".repeat(131073) });
    expect((await POST(large)).status).toBe(413);
  });
  it("refuses split grants before private access and suppresses costs after late revocation/account switch", async () => {
    const denied = fakeScopeClient({ rpc: { data: record, error: null } }); create.mockResolvedValue(denied);
    const result = await GET(new Request(url)); expect(result.status).toBe(403); expect(denied.rpcCalls).toEqual([]);
    const late = fakeScopeClient({ grants, rpc: { data: record, error: null } });
    late.auth.getUser.mockResolvedValueOnce({ data: { user: { id: FAKE_USER } }, error: null }).mockResolvedValueOnce({ data: { user: { id } }, error: null }); create.mockResolvedValue(late);
    const hidden = await GET(new Request(url)); expect(hidden.status).toBe(403); expect(await hidden.text()).not.toContain("123.45");
  });
  it("returns neutral conflicts/unavailability and never raw SQL details or cost values", async () => {
    for (const [error, status] of [[{ code: "23505", message: "STOCK_OPERATION_CONFLICT" }, 409], [{ code: "XX000", message: "raw private 123.45" }, 503]] as const) {
      create.mockResolvedValue(fakeScopeClient({ grants, rpc: { data: null, error } }));
      const result = await POST(request({ action: "save", id, expectedRevision: 0, draft })); expect(result.status).toBe(status); expect(await result.text()).not.toMatch(/raw|123\.45/);
    }
  });
});

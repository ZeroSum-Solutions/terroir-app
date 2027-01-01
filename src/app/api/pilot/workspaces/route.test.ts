import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ create: vi.fn(), personal: vi.fn(), business: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));
vi.mock("@/lib/pilot/collection-scope", () => ({ listPersonalContexts: mocks.personal }));
vi.mock("@/lib/pilot/scope-context", async (original) => ({ ...await original<object>(), resolvePilotScope: mocks.business }));
import { GET } from "./route";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const context = { businessId: id(1), businessName: "Venue owner", venueId: id(2), venueName: "North", role: "staff" };
const grant = { actor_id: id(4), tenant_id: id(1), tenant_kind: "business", scope_kind: "venue", venue_id: id(2), revoked_at: null, can_receive: false, can_correct: false, can_service: true, can_count: false, can_manage_collection: false,
  role_label: "staff", can_view_catalog: true, view_cost: false, enter_cost: false, can_reconcile_pos: false, can_manage_places: false, can_place_sealed: false };
const grantResult = { data: [grant] as Record<string, unknown>[], error: null as null | { code: string }, count: undefined as number | undefined };
const range = vi.fn(() => Promise.resolve(grantResult));
const order = vi.fn(() => ({ range }));
const active = vi.fn(() => ({ order }));
const actorFilter = vi.fn(() => ({ is: active }));
const from = vi.fn(() => ({ select: () => ({ eq: actorFilter }) }));

beforeEach(() => {
  vi.clearAllMocks();
  grantResult.data = [{ ...grant }]; grantResult.error = null; grantResult.count = undefined;
  range.mockImplementation(() => Promise.resolve(grantResult));
  mocks.create.mockResolvedValue({ from });
  mocks.personal.mockResolvedValue({ kind: "listed", actorUserId: id(3), actorId: id(4), contexts: [] });
  mocks.business.mockResolvedValue({ kind: "resolved", actorUserId: id(3), actorId: id(4), context });
});

describe("authenticated workspace projection", () => {
  it("names the signed-in account beside its scope labels and capabilities, and never its ledger actor", async () => {
    const response = await GET(new Request("http://localhost/api/pilot/workspaces"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
    const answer = await response.json();
    expect(JSON.stringify(answer)).not.toContain(id(4));
    expect(answer).toEqual({ accountId: id(3), contexts: [{ kind: "business", tenantId: id(1), tenantName: "Venue owner", venueId: id(2), venueName: "North", capabilities: { receive: false, correct: false, service: true, count: false, collection: false } }] });
  });

  it("requests only unrevoked grants for the ledger actor in stable id order", async () => {
    const response = await GET(new Request("http://localhost/api/pilot/workspaces"));
    expect(response.status).toBe(200);
    expect(from).toHaveBeenCalledWith("scope_grants");
    expect(actorFilter).toHaveBeenCalledWith("actor_id", id(4));
    expect(active).toHaveBeenCalledWith("revoked_at", null);
    expect(order).toHaveBeenCalledWith("id");
    expect(range).toHaveBeenCalledWith(0, 499);
  });

  it("pages through more than 1,000 grants and fails closed on incomplete count", async () => {
    const padding = Array.from({ length: 500 }, () => ({ ...grant, can_count: false }));
    range
      .mockResolvedValueOnce({ data: padding, error: null, count: 1001 })
      .mockResolvedValueOnce({ data: padding, error: null, count: undefined })
      .mockResolvedValueOnce({ data: [{ ...grant, can_count: true }], error: null, count: undefined });
    const full = await GET(new Request("http://localhost/api/pilot/workspaces"));
    expect(full.status).toBe(200);
    expect((await full.json()).contexts[0].capabilities.count).toBe(true);
    expect(range).toHaveBeenNthCalledWith(1, 0, 499);
    expect(range).toHaveBeenNthCalledWith(2, 500, 999);
    expect(range).toHaveBeenNthCalledWith(3, 1000, 1499);

    range.mockResolvedValueOnce({ data: [grant], error: null, count: 2 });
    const short = await GET(new Request("http://localhost/api/pilot/workspaces"));
    expect(short.status).toBe(503);
  });

  it("rejects a different ledger actor even when the auth user stays the same", async () => {
    mocks.business.mockResolvedValue({ kind: "resolved", actorUserId: id(3), actorId: id(8), context });
    const response = await GET(new Request("http://localhost/api/pilot/workspaces"));
    expect(response.status).toBe(401);
    expect(from).not.toHaveBeenCalled();
  });

  it("marks the business's owner, and no one whose access falls short of an owner's", async () => {
    const full = { ...grant, scope_kind: "business_all", venue_id: null, role_label: "owner", can_receive: true, can_correct: true, can_count: true,
      view_cost: true, enter_cost: true, can_reconcile_pos: true, can_manage_places: true, can_place_sealed: true };
    const read = async (row: Record<string, unknown>) => { grantResult.data = [row]; return (await (await GET(new Request("http://localhost/api/pilot/workspaces"))).json()).contexts[0].owner; };
    expect(await read(full)).toBe(true);
    for (const short of [{ role_label: "staff" }, { scope_kind: "venue", venue_id: id(2) }, { view_cost: false }, { can_place_sealed: false }, { can_manage_collection: true }, { tenant_id: id(50) }, { actor_id: id(99) }]) {
      expect(await read({ ...full, ...short }), JSON.stringify(short)).toBeUndefined();
    }
  });

  it("does not borrow a foreign venue or revoked grant's count capability", async () => {
    grantResult.data.push({ ...grant, actor_id: id(99), can_count: true }, { ...grant, venue_id: id(9), can_count: true }, { ...grant, revoked_at: "2026-10-11T00:00:00Z", can_count: true });
    const response = await GET(new Request("http://localhost/api/pilot/workspaces"));
    expect((await response.json()).contexts[0].capabilities.count).toBe(false);
  });

  it("offers an owner-personal context without fabricating a business venue", async () => {
    mocks.personal.mockResolvedValue({ kind: "listed", actorUserId: id(3), actorId: id(4), contexts: [{ tenantId: id(5), tenantName: "My collection" }] });
    mocks.business.mockResolvedValue({ kind: "response", response: Response.json({ message: "No business" }, { status: 403 }) });
    grantResult.data = [{ ...grant, tenant_id: id(5), tenant_kind: "personal", scope_kind: "personal", venue_id: null, can_service: false, can_manage_collection: true }];
    const response = await GET(new Request("http://localhost/api/pilot/workspaces"));
    const [personal] = (await response.json()).contexts;
    expect(personal.kind).toBe("personal"); expect(personal.venueId).toBeNull();
    expect(personal.capabilities.collection).toBe(true); expect(personal.capabilities.service).toBe(false);
  });

  it("rejects a changed auth identity and does not publish partial contexts", async () => {
    mocks.business.mockResolvedValue({ kind: "resolved", actorUserId: id(9), actorId: id(4), context });
    const response = await GET(new Request("http://localhost/api/pilot/workspaces"));
    expect(response.status).toBe(401); expect(from).not.toHaveBeenCalled();
  });

  it("checks the internal actor identity for multiple business contexts", async () => {
    const response = () => Response.json({ code: "pilot_context_required", contexts: [context] }, { status: 409 });
    mocks.business.mockResolvedValue({ kind: "response", response: response(), contextIdentity: { actorUserId: id(9), actorId: id(4) }, contexts: [context] });
    expect((await GET(new Request("http://localhost/api/pilot/workspaces"))).status).toBe(401);
    expect(from).not.toHaveBeenCalled();
    mocks.business.mockResolvedValue({ kind: "response", response: response(), contextIdentity: { actorUserId: id(3), actorId: id(4) }, contexts: [context] });
    expect((await GET(new Request("http://localhost/api/pilot/workspaces"))).status).toBe(200);
  });

  it("fails closed when the capability projection fails or changes shape", async () => {
    grantResult.data = [{ ...grant, can_count: "yes" }];
    expect((await GET(new Request("http://localhost/api/pilot/workspaces"))).status).toBe(503);
    grantResult.data = [grant]; grantResult.error = { code: "offline" };
    expect((await GET(new Request("http://localhost/api/pilot/workspaces"))).status).toBe(503);
  });

  it("requires authentication and rejects query selection without data access", async () => {
    expect((await GET(new Request(`http://localhost/api/pilot/workspaces?tenantId=${id(1)}`))).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
    mocks.personal.mockResolvedValue({ kind: "response", response: Response.json({ message: "Sign in" }, { status: 401 }) });
    expect((await GET(new Request("http://localhost/api/pilot/workspaces"))).status).toBe(401);
    expect(mocks.business).not.toHaveBeenCalled();
  });
});

const memberA = { id: id(4), auth_user_id: id(3), disabled_at: null };
const memberB = { id: id(8), auth_user_id: id(7), disabled_at: null };
const businessGrant = { ...grant, role_label: "staff", can_view_catalog: true, can_service: false };
const personalGrant = {
  ...businessGrant, tenant_id: id(5), tenant_kind: "personal", scope_kind: "personal",
  venue_id: null, can_manage_collection: true,
};
const noFlags = { receive: false, correct: false, service: false, count: false, collection: false };
type Row = Record<string, unknown>;
const setupStatus = (actor: "none" | "active" | "disabled") => ({ data: { version: 1, actor, owned: [], otherAccess: false }, error: null });

// Exercise both real context readers. Only the authenticated actor's grants are visible
// to the client. The route's separate post-query actor check is exercised above.
function workspaces(userId: string, grants: Row[], user: Row = {}, setup: { data: unknown; error: unknown } = setupStatus("none")) {
  const actors = [memberA, memberB];
  const actor = actors.find((row) => row.auth_user_id === userId);
  const tables: Record<string, Row[]> = {
    actors,
    scope_grants: grants.filter((row) => row.actor_id === actor?.id),
    tenants: [
      { id: id(1), name: "Business A", kind: "business" },
      { id: id(5), name: "Collection A", kind: "personal" },
    ],
    venues: [
      { id: id(2), name: "Venue A", business_id: id(1) },
      { id: id(6), name: "Venue B", business_id: id(1) },
    ],
    personal_contexts: [{ id: id(5), owner_actor_id: memberA.id }],
  };
  mocks.create.mockResolvedValueOnce({
    auth: { getUser: async () => ({ data: { user: { id: userId, ...user } }, error: null }) },
    // Row security hides a turned-off actor from the tables; only this function tells it from no actor at all.
    rpc: async (name: string) => name === "pilot_setup_status" ? setup : { data: null, error: { message: `${name}: not in this test` } },
    from(table: string) {
      let rows = tables[table];
      let keys: string[];
      function filter(column: string, value: unknown) {
        rows = rows.filter((row) => row[column] === value);
        return query;
      }
      const query = {
        eq: filter, is: filter,
        order(column: string) {
          rows = [...rows].sort((left, right) => String(left[column]).localeCompare(String(right[column])));
          return query;
        },
        range(from: number, to: number) {
          rows = rows.slice(from, to + 1);
          return query;
        },
        select(columns: string) {
          keys = columns.split(",");
          return query;
        },
        then(resolve: (result: unknown) => unknown) {
          const data = rows.map((row) => Object.fromEntries(keys.map((key) => [key, row[key]])));
          return Promise.resolve({ data, error: null }).then(resolve);
        },
      };
      return query;
    },
  });
  return GET(new Request("http://localhost/api/pilot/workspaces"));
}

describe("workspace authority from signed-in scope readers", () => {
  beforeEach(async () => {
    const personal = await vi.importActual<typeof import("@/lib/pilot/collection-scope")>("@/lib/pilot/collection-scope");
    const business = await vi.importActual<typeof import("@/lib/pilot/scope-context")>("@/lib/pilot/scope-context");
    mocks.personal.mockImplementation(personal.listPersonalContexts);
    mocks.business.mockImplementation(business.resolvePilotScope);
  });

  it("returns 403 for a signed-in user without an enabled actor", async () => {
    expect((await workspaces(id(99), [businessGrant])).status).toBe(403);
  });

  it("says that an account was made for a member, also before joining gave it an actor, and only by the server's own mark", async () => {
    const marked = { app_metadata: { terroir_member: true } };
    const joining = await workspaces(id(99), [], marked);
    expect([joining.status, joining.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await joining.json()).toEqual({ accountId: id(99), member: true, contexts: [] });
    const joined = await (await workspaces(memberA.auth_user_id, [personalGrant], marked)).json();
    expect([joined.member, joined.contexts.length]).toEqual([true, 1]);
    for (const own of [{ user_metadata: { terroir_member: true } }, { app_metadata: { terroir_member: "true" } }, { app_metadata: {} }]) {
      expect((await workspaces(id(99), [], own)).status, JSON.stringify(own)).toBe(403);
      expect(await (await workspaces(memberA.auth_user_id, [], own)).json()).toEqual({ accountId: memberA.auth_user_id, contexts: [] });
    }
  });

  it("keeps refusing a member whose account is turned off, and guesses nothing when it can't tell", async () => {
    const marked = { app_metadata: { terroir_member: true } };
    const refused = await workspaces(id(99), [], marked, setupStatus("disabled"));
    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe(await (await workspaces(id(99), [])).text());
    expect((await workspaces(id(99), [], marked, { data: null, error: { message: "offline" } })).status).toBe(503);
  });

  it("reads again for a member who finished joining between the two reads", async () => {
    const real = mocks.personal.getMockImplementation()!;
    mocks.personal.mockImplementationOnce(async () => ({ kind: "member-without-actor", actorUserId: memberA.auth_user_id, response: new Response(null, { status: 403 }) })).mockImplementation(real);
    const answer = await workspaces(memberA.auth_user_id, [personalGrant], { app_metadata: { terroir_member: true } }, setupStatus("active"));
    const { member, contexts } = await answer.json();
    expect([answer.status, member, contexts.length]).toEqual([200, true, 1]);
  });

  it("returns 200 with no contexts for an enabled actor with no grants", async () => {
    // The listing consumes a business 403 and still publishes the personal list.
    const response = await workspaces(memberA.auth_user_id, []);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accountId: memberA.auth_user_id, contexts: [] });
  });

  it("returns only the exact venue and gives an owner no implicit flags", async () => {
    const response = await workspaces(memberA.auth_user_id, [{ ...businessGrant, role_label: "owner" }]);
    expect(response.status).toBe(200);
    expect((await response.json()).contexts).toEqual([
      expect.objectContaining({ kind: "business", tenantId: id(1), venueId: id(2), capabilities: noFlags }),
    ]);
  });

  it("combines each flag across covering rows only at the matching venue", async () => {
    const response = await workspaces(memberA.auth_user_id, [
      { ...businessGrant, scope_kind: "business_all", venue_id: null, can_receive: true, can_count: true },
      { ...businessGrant, can_service: true, can_correct: true },
    ]);
    expect(response.status).toBe(200);
    const broad = { ...noFlags, receive: true, count: true };
    expect((await response.json()).contexts).toEqual([
      expect.objectContaining({ venueId: id(2), capabilities: { ...broad, service: true, correct: true } }),
      expect.objectContaining({ venueId: id(6), capabilities: broad }),
    ]);
  });

  it("includes a non-catalog row's flags when another grant makes the venue visible", async () => {
    // The second grant read tests coverage without checking can_view_catalog again.
    const response = await workspaces(memberA.auth_user_id, [
      { ...businessGrant, scope_kind: "business_all", venue_id: null, can_view_catalog: false, can_count: true },
      businessGrant,
    ]);
    expect(response.status).toBe(200);
    expect((await response.json()).contexts).toEqual([
      expect.objectContaining({ venueId: id(2), capabilities: { ...noFlags, count: true } }),
    ]);
  });

  it("keeps the two members' flags separate at the same business and venue", async () => {
    const rows = [
      { ...businessGrant, can_receive: true, can_correct: true },
      { ...businessGrant, actor_id: memberB.id, can_service: true, can_count: true },
    ];
    const a = await workspaces(memberA.auth_user_id, rows);
    const b = await workspaces(memberB.auth_user_id, rows);
    expect([a.status, b.status]).toEqual([200, 200]);
    const venue = { kind: "business", tenantId: id(1), venueId: id(2) };
    expect((await a.json()).contexts).toEqual([
      expect.objectContaining({ ...venue, capabilities: { ...noFlags, receive: true, correct: true } }),
    ]);
    expect((await b.json()).contexts).toEqual([
      expect.objectContaining({ ...venue, capabilities: { ...noFlags, service: true, count: true } }),
    ]);
  });

  it("includes an owned personal context alongside the business with separate capabilities", async () => {
    const response = await workspaces(memberA.auth_user_id, [{ ...businessGrant, can_service: true }, personalGrant]);
    expect(response.status).toBe(200);
    expect((await response.json()).contexts).toEqual([
      expect.objectContaining({ kind: "business", venueId: id(2), capabilities: { ...noFlags, service: true } }),
      expect.objectContaining({
        kind: "personal", tenantId: id(5), venueId: null, capabilities: { ...noFlags, collection: true },
      }),
    ]);
  });

  it("omits an owned personal context without collection management", async () => {
    const response = await workspaces(memberA.auth_user_id, [{ ...personalGrant, can_manage_collection: false }]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accountId: memberA.auth_user_id, contexts: [] });
  });

  it("omits an unowned personal context even with a collection grant", async () => {
    const response = await workspaces(memberB.auth_user_id, [{ ...personalGrant, actor_id: memberB.id }]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accountId: memberB.auth_user_id, contexts: [] });
  });
});

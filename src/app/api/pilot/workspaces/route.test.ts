import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ create: vi.fn(), personal: vi.fn(), business: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));
vi.mock("@/lib/pilot/collection-scope", () => ({ listPersonalContexts: mocks.personal }));
vi.mock("@/lib/pilot/scope-context", async (original) => ({ ...await original<object>(), resolvePilotScope: mocks.business }));
import { GET } from "./route";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const context = { businessId: id(1), businessName: "Venue owner", venueId: id(2), venueName: "North", role: "staff" };
const grant = { actor_id: id(4), tenant_id: id(1), tenant_kind: "business", scope_kind: "venue", venue_id: id(2), revoked_at: null, can_receive: false, can_correct: false, can_service: true, can_count: false, can_manage_collection: false };
const grantResult = { data: [grant] as Record<string, unknown>[], error: null as null | { code: string } };
const from = vi.fn(() => ({ select: () => ({ eq: () => ({ is: () => Promise.resolve(grantResult) }) }) }));

beforeEach(() => {
  vi.clearAllMocks();
  grantResult.data = [{ ...grant }]; grantResult.error = null;
  mocks.create.mockResolvedValue({ from });
  mocks.personal.mockResolvedValue({ kind: "listed", actorUserId: id(3), actorId: id(4), contexts: [] });
  mocks.business.mockResolvedValue({ kind: "resolved", actorUserId: id(3), actorId: id(4), context });
});

describe("authenticated workspace projection", () => {
  it("returns only scope labels and capabilities, without either actor identity", async () => {
    const response = await GET(new Request("http://localhost/api/pilot/workspaces"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
    expect(await response.json()).toEqual({ contexts: [{ kind: "business", tenantId: id(1), tenantName: "Venue owner", venueId: id(2), venueName: "North", capabilities: { receive: false, correct: false, service: true, count: false, collection: false } }] });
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

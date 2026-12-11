import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeScopeClient, fakeVenueGrant, FAKE_USER, FAKE_BUSINESS_A, FAKE_VENUE_A1 } from "@/test/fixtures/pilot-scope-client";
const create = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: create }));
import { GET } from "./route";
const request = () => new Request(`http://localhost/api/pilot/receiving/cost-permission?businessId=${FAKE_BUSINESS_A}&venueId=${FAKE_VENUE_A1}`);
beforeEach(() => vi.resetAllMocks());
describe("fresh receiving cost permission", () => {
  it("returns identity and one combined capability boolean only", async () => {
    const fake = fakeScopeClient({ grants: { data: [fakeVenueGrant({ enter_cost: true, view_cost: true })], error: null } }); create.mockResolvedValue(fake);
    const result = await GET(request()); expect(result.status).toBe(200); expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toEqual({ scope: { actorUserId: FAKE_USER, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 }, canEnterAndViewCost: true });
    expect(fake.rpcCalls).toEqual([]);
  });
  it("does not combine split grants or accept a late account switch", async () => {
    const fake = fakeScopeClient({ grants: { data: [fakeVenueGrant({ enter_cost: true }), fakeVenueGrant({ view_cost: true })], error: null } }); create.mockResolvedValue(fake);
    expect((await (await GET(request())).json()).canEnterAndViewCost).toBe(false);
    fake.auth.getUser.mockResolvedValueOnce({ data: { user: { id: FAKE_USER } }, error: null }).mockResolvedValueOnce({ data: { user: { id: FAKE_BUSINESS_A } }, error: null });
    expect((await GET(request())).status).toBe(403);
  });
  it("denies signed out and foreign venue contexts", async () => {
    create.mockResolvedValue(fakeScopeClient({ user: null })); expect((await GET(request())).status).toBe(401);
    create.mockResolvedValue(fakeScopeClient()); expect((await GET(new Request(`http://localhost/api/pilot/receiving/cost-permission?businessId=${FAKE_BUSINESS_A}&venueId=20000000-0000-4000-8000-000000000099`))).status).toBe(403);
  });
});

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessTables, id, SCOPE, venueClient } from "@/adapters/pilot/brief/venue-rows.test-helper";
import { FAKE_BUSINESS_B, FAKE_VENUE_B1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import * as route from "./route";

const mock = vi.hoisted(() => ({ create: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));

const { tenantId, venueId } = SCOPE;
const answer = { version: 1, tenantId, venueId, reversed: [id(1)], countedToZero: [id(2)] };
const get = (businessId: string = tenantId, venue: string = venueId) =>
  route.GET(new Request(`http://localhost/api/pilot/count/deliveries?businessId=${businessId}&venueId=${venue}`));
beforeEach(() => {
  mock.rpc.mockReset().mockResolvedValue({ data: answer, error: null });
  mock.create.mockResolvedValue(Object.assign(venueClient(accessTables().tables).client, { rpc: mock.rpc }));
});

describe("the /api/pilot/count/deliveries route", () => {
  it("answers GET only", () => expect(Object.keys(route)).toEqual(["GET"]));

  it("names this venue's reversed and counted-to-zero deliveries, from one call", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ scope: SCOPE, reversed: [id(1)], countedToZero: [id(2)] });
    expect(mock.rpc.mock.calls).toEqual([["pilot_read_count_deliveries", { p_tenant_id: tenantId, p_venue_id: venueId }]]);
  });

  it.each([
    ["the database refuses", { data: null, error: { code: "42501", message: "COUNT_DELIVERIES_DENIED" } }],
    ["the function is not there yet", { data: null, error: { code: "PGRST202", message: "not found" } }],
    ["the answer is for another venue", { data: { ...answer, venueId: FAKE_VENUE_B1 }, error: null }],
    ["the answer is no answer", { data: { version: 1 }, error: null }],
  ])("says it can't be read when %s", async (_why, result) => {
    mock.rpc.mockResolvedValue(result);
    expect((await get()).status).toBe(503);
  });

  it("refuses a signed-out person and a venue the person has no access to, before reading", async () => {
    expect((await get(FAKE_BUSINESS_B, FAKE_VENUE_B1)).status).toBe(403);
    mock.create.mockResolvedValue(Object.assign(fakeScopeClient({ user: null }), { rpc: mock.rpc }));
    expect((await get()).status).toBe(401);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
});

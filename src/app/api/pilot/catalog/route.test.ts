import { beforeEach, describe, expect, it, vi } from "vitest";

const createClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }));

import { GET, HEAD } from "./route";

type Result = { data: unknown; error: unknown };

const BUSINESS_A = "10000000-0000-0000-0000-000000000001";
const BUSINESS_B = "10000000-0000-0000-0000-000000000002";
const VENUE_A1 = "20000000-0000-0000-0000-000000000001";
const VENUE_B1 = "20000000-0000-0000-0000-000000000002";
const VENUE_B2 = "20000000-0000-0000-0000-000000000003";

function request(params = ""): Request {
  return new Request(`http://localhost/api/pilot/catalog${params}`);
}

function query(result: Result, paged = false, afterPage?: () => void, rowCap = Infinity, ignoreCursor = false) {
  const chain: Record<string, unknown> = {};
  let cursor: string | undefined;
  let start = 0;
  let end = 999;
  for (const method of ["select", "eq", "is", "order"]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.gt = vi.fn((_column: string, value: string) => { cursor = value; return chain; });
  chain.range = vi.fn((from: number, to: number) => {
    start = from;
    end = to;
    return chain;
  });
  chain.then = (resolve: (value: Result) => unknown, reject: (error: unknown) => unknown) => {
    const page = paged && Array.isArray(result.data)
      ? { ...result, data: result.data.filter(row => ignoreCursor || cursor === undefined || row.approval_id > cursor).slice(start, Math.min(end + 1, start + rowCap)) }
      : result;
    if (paged) afterPage?.();
    return Promise.resolve(page).then(resolve, reject);
  };
  return chain;
}

function venueGrant(overrides: Record<string, unknown> = {}) {
  return {
    tenant_id: BUSINESS_A,
    tenant_kind: "business",
    scope_kind: "venue",
    venue_id: VENUE_A1,
    role_label: "staff",
    can_view_catalog: true,
    revoked_at: null,
    ...overrides,
  };
}

function configuredClient(options: {
  user?: { id: string } | null;
  authError?: { status?: number } | null;
  grants?: Result;
  businesses?: Result;
  venues?: Result;
  catalog?: Result;
  afterCatalogPage?: () => void;
  catalogRowCap?: number;
  catalogIgnoreCursor?: boolean;
} = {}) {
  const relations = {
    scope_grants: query(options.grants ?? { data: [venueGrant()], error: null }),
    tenants: query(options.businesses ?? {
      data: [{ id: BUSINESS_A, name: "Business A" }], error: null,
    }),
    venues: query(options.venues ?? {
      data: [{ id: VENUE_A1, business_id: BUSINESS_A, name: "Venue A1" }], error: null,
    }),
    pilot_v1_approved_catalog: query(options.catalog ?? {
      data: [{
        approval_id: "30000000-0000-0000-0000-000000000001",
        producer_name: "Producer",
        wine_name: "Wine",
        vintage_kind: "year",
        vintage_year: 2019,
        package_kind: "bottle",
        volume_ml: 750,
        country_code: "FR",
      }],
      error: null,
    }, true, options.afterCatalogPage, options.catalogRowCap, options.catalogIgnoreCursor),
  };
  return {
    auth: { getUser: vi.fn().mockResolvedValue({
      data: { user: options.user === undefined ? { id: "50000000-0000-0000-0000-000000000009" } : options.user },
      error: options.authError ?? null,
    }) },
    from: vi.fn((relation: keyof typeof relations) => relations[relation]),
    relations,
  };
}

describe("GET /api/pilot/catalog", () => {
  beforeEach(() => {
    createClientMock.mockReset();
  });

  it("returns the complete scoped catalog beyond the API row cap", async () => {
    const data = Array.from({ length: 1001 }, (_, index) => ({
      approval_id: `30000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
      producer_name: "Producer",
      wine_name: `Wine ${index}`,
      vintage_kind: "year",
      vintage_year: 2019,
      package_kind: "bottle",
      volume_ml: 750,
      country_code: "FR",
    }));
    let pages = 0;
    const client = configuredClient({ catalog: { data, error: null }, afterCatalogPage: () => {
      if (++pages === 1) data.shift();
    } });
    createClientMock.mockResolvedValue(client);
    const response = await GET(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.catalog).toHaveLength(1001);
    expect(body.catalog).toContainEqual(expect.objectContaining({ wineName: "Wine 1000" }));
    expect(client.relations.pilot_v1_approved_catalog.range).toHaveBeenNthCalledWith(1, 0, 999);
    expect(client.relations.pilot_v1_approved_catalog.range).toHaveBeenNthCalledWith(2, 0, 999);
    expect(client.relations.pilot_v1_approved_catalog.order).toHaveBeenCalledWith("approval_id");
  });

  it("keeps reading when a hosted row cap returns pages shorter than 1000", async () => {
    const data = Array.from({ length: 1201 }, (_, index) => ({
      approval_id: `30000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
      producer_name: "Producer", wine_name: `Wine ${index}`, vintage_kind: "year", vintage_year: 2019,
      package_kind: "bottle", volume_ml: 750, country_code: "FR",
    }));
    createClientMock.mockResolvedValue(configuredClient({ catalog: { data, error: null }, catalogRowCap: 500 }));
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect((await response.json()).catalog).toHaveLength(1201);
  });

  const catalogRows = (count: number) => Array.from({ length: count }, (_, index) => ({
    approval_id: `30000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
    producer_name: "Producer", wine_name: `Wine ${index}`, vintage_kind: "year", vintage_year: 2019,
    package_kind: "bottle", volume_ml: 750, country_code: "FR",
  }));
  // The 10,000-row bound mirrors the sibling readers; no catalog size limit is stated in the PRD or C1-C10 contracts.
  it("fails closed with 503 instead of returning a catalog above 10,000 rows", async () => {
    createClientMock.mockResolvedValue(configuredClient({ catalog: { data: catalogRows(10_001), error: null } }));
    const response = await GET(request());
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).not.toHaveProperty("catalog");
    expect(body).toEqual({ code: "catalog_too_large", message: expect.stringContaining("exceeds the 10,000-row limit") });
    expect(body.message).toMatch(/\?limit.*\?cursor/);
  });
  it("accepts exactly 10,000 catalog rows", async () => {
    createClientMock.mockResolvedValue(configuredClient({ catalog: { data: catalogRows(10_000), error: null } }));
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect((await response.json()).catalog).toHaveLength(10_000);
  });
  it("fails closed with 503 when the cursor does not advance instead of looping", async () => {
    const client = configuredClient({ catalog: { data: catalogRows(1500), error: null }, catalogIgnoreCursor: true });
    createClientMock.mockResolvedValue(client);
    const response = await GET(request());
    expect(response.status).toBe(503);
    // Stops at the second (replayed) page rather than running on to the row cap.
    expect(client.relations.pilot_v1_approved_catalog.range).toHaveBeenCalledTimes(2);
  });

  describe("keyset paging (?limit, ?cursor)", () => {
    const bigRows = (count: number) => catalogRows(count);
    async function readAll(client: ReturnType<typeof configuredClient>, limit: number) {
      createClientMock.mockResolvedValue(client);
      const ids: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 200; guard++) {
        const response: Response = await GET(request(`?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`));
        expect(response.status).toBe(200);
        const body = await response.json();
        ids.push(...body.catalog.map((row: { approvalId: string }) => row.approvalId));
        cursor = body.page.nextCursor;
        if (cursor === null) return ids;
      }
      throw new Error("paging did not terminate");
    }

    it("reads a catalog above 10,000 rows fully, exactly and once through pages", async () => {
      const data = bigRows(12_345);
      const ids = await readAll(configuredClient({ catalog: { data, error: null } }), 1000);
      expect(ids).toEqual(data.map((row) => row.approval_id));
    });

    it("stays exact when the API row cap returns fewer rows than requested", async () => {
      const data = bigRows(2_345);
      const ids = await readAll(configuredClient({ catalog: { data, error: null }, catalogRowCap: 300 }), 1000);
      expect(ids).toEqual(data.map((row) => row.approval_id));
    });

    it("reports no next cursor on an exact final page", async () => {
      createClientMock.mockResolvedValue(configuredClient({ catalog: { data: bigRows(10), error: null } }));
      const body = await (await GET(request("?limit=10"))).json();
      expect(body.catalog).toHaveLength(10);
      expect(body.page).toEqual({ nextCursor: null });
    });

    it("returns a full page with a cursor and orders by approval id", async () => {
      createClientMock.mockResolvedValue(configuredClient({ catalog: { data: bigRows(11), error: null } }));
      const body = await (await GET(request("?limit=10"))).json();
      expect(body.catalog).toHaveLength(10);
      expect(body.page.nextCursor).toBe(body.catalog[9].approvalId);
    });

    it("does not refuse an oversized catalog when only a page or the scope is requested", async () => {
      createClientMock.mockResolvedValue(configuredClient({ catalog: { data: bigRows(10_001), error: null } }));
      const response = await GET(request("?limit=1"));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.catalog).toHaveLength(1);
      expect(body.scope.venueId).toBe(VENUE_A1);
    });

    it("keeps the scoped predicates and the private DTO boundary on every page", async () => {
      const client = configuredClient({ catalog: { data: bigRows(3), error: null } });
      createClientMock.mockResolvedValue(client);
      const body = await (await GET(request("?limit=2"))).json();
      const chain = client.relations.pilot_v1_approved_catalog;
      expect(chain.eq).toHaveBeenCalledWith("business_id", BUSINESS_A);
      expect(chain.eq).toHaveBeenCalledWith("venue_id", VENUE_A1);
      expect(Object.keys(body.catalog[0]).sort()).toEqual([
        "approvalId", "countryCode", "packageKind", "producerName", "vintageKind", "vintageYear", "volumeMl", "wineName",
      ]);
      expect(client.from).not.toHaveBeenCalledWith(expect.stringMatching(/cost/i));
    });

    it("rejects malformed or repeated limit and cursor", async () => {
      createClientMock.mockResolvedValue(configuredClient());
      for (const bad of ["?limit=0", "?limit=1001", "?limit=abc", "?limit=1.5", "?limit=1&limit=2",
        "?cursor=not-a-uuid", `?cursor=${"30000000-0000-0000-0000-000000000001"}&cursor=${"30000000-0000-0000-0000-000000000002"}`]) {
        expect((await GET(request(bad))).status, bad).toBe(400);
      }
    });

    it("fails closed when a page's cursor does not advance", async () => {
      createClientMock.mockResolvedValue(configuredClient({
        catalog: { data: bigRows(1500), error: null }, catalogIgnoreCursor: true,
      }));
      const response = await GET(request("?limit=1000&cursor=30000000-0000-0000-0000-000000000900"));
      expect(response.status).toBe(503);
    });
  });

  it("requires a verified session", async () => {
    createClientMock.mockResolvedValue(configuredClient({ user: null }));
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("distinguishes an unavailable Auth service", async () => {
    createClientMock.mockResolvedValue(configuredClient({
      user: null, authError: { status: 503 },
    }));
    expect((await GET(request())).status).toBe(503);
  });

  it("rejects incomplete, duplicate, or malformed context selections", async () => {
    for (const params of [
      `?businessId=${BUSINESS_A}`,
      `?businessId=${BUSINESS_A}&venueId=not-a-uuid`,
      `?businessId=${BUSINESS_A}&businessId=${BUSINESS_B}&venueId=${VENUE_A1}`,
    ]) {
      createClientMock.mockResolvedValueOnce(configuredClient());
      const response = await GET(request(params));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message: "Select a valid business and venue." });
    }
  });

  it("denies when no active canonical grant covers an RLS-visible venue", async () => {
    const deniedGrantSets = [
      [],
      [venueGrant({ revoked_at: "2026-09-07T00:00:00.000Z" })],
      [venueGrant({ can_view_catalog: false })],
      [venueGrant({ tenant_kind: "personal", scope_kind: "personal", venue_id: null })],
    ];
    for (const grants of deniedGrantSets) {
      createClientMock.mockResolvedValueOnce(configuredClient({
        grants: { data: grants, error: null },
      }));
      expect((await GET(request())).status).toBe(403);
    }
  });

  it("keeps the existing success DTO for one unambiguous venue context", async () => {
    const client = configuredClient();
    createClientMock.mockResolvedValue(client);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("vary")).toBe("Cookie");
    const body = await response.json();
    expect(body).toEqual({
      scope: {
        actorUserId: "50000000-0000-0000-0000-000000000009",
        businessId: BUSINESS_A,
        businessName: "Business A",
        venueId: VENUE_A1,
        venueName: "Venue A1",
        role: "staff",
      },
      catalog: [{
        approvalId: "30000000-0000-0000-0000-000000000001",
        producerName: "Producer",
        wineName: "Wine",
        vintageKind: "year",
        vintageYear: 2019,
        packageKind: "bottle",
        volumeMl: 750,
        countryCode: "FR",
      }],
    });
    expect(JSON.stringify(body)).not.toMatch(/cost|currency|source/);
    expect(client.from).toHaveBeenCalledWith("scope_grants");
    expect(client.from).toHaveBeenCalledWith("pilot_v1_approved_catalog");
    expect(client.from).not.toHaveBeenCalledWith("pilot_actor_grants");
    expect(client.from).not.toHaveBeenCalledWith("pilot_v1_approved_catalog_cost");
  });

  it("requires an explicit selection when canonical grants resolve to multiple contexts", async () => {
    const client = configuredClient({
      grants: { data: [
        venueGrant(),
        venueGrant({
          tenant_id: BUSINESS_B,
          scope_kind: "business_all",
          venue_id: null,
          role_label: "owner",
        }),
      ], error: null },
      businesses: { data: [
        { id: BUSINESS_A, name: "Business A" },
        { id: BUSINESS_B, name: "Business B" },
      ], error: null },
      venues: { data: [
        { id: VENUE_A1, business_id: BUSINESS_A, name: "Venue A1" },
        { id: VENUE_B1, business_id: BUSINESS_B, name: "Venue B1" },
        { id: VENUE_B2, business_id: BUSINESS_B, name: "Venue B2" },
      ], error: null },
    });
    createClientMock.mockResolvedValue(client);

    const response = await GET(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "pilot_context_required",
      message: "Select a business and venue.",
      contexts: [
        { businessId: BUSINESS_A, businessName: "Business A", venueId: VENUE_A1, venueName: "Venue A1", role: "staff" },
        { businessId: BUSINESS_B, businessName: "Business B", venueId: VENUE_B1, venueName: "Venue B1", role: "owner" },
        { businessId: BUSINESS_B, businessName: "Business B", venueId: VENUE_B2, venueName: "Venue B2", role: "owner" },
      ],
    });
    expect(client.from).not.toHaveBeenCalledWith("pilot_v1_approved_catalog");
  });

  it("accepts an exact RLS-derived business-wide context selection", async () => {
    const client = configuredClient({
      grants: { data: [venueGrant({
        scope_kind: "business_all", venue_id: null, role_label: "owner",
      })], error: null },
      venues: { data: [
        { id: VENUE_A1, business_id: BUSINESS_A, name: "Venue A1" },
        { id: VENUE_B1, business_id: BUSINESS_A, name: "Venue A2" },
      ], error: null },
    });
    createClientMock.mockResolvedValue(client);

    const response = await GET(request(`?businessId=${BUSINESS_A}&venueId=${VENUE_B1}`));
    expect(response.status).toBe(200);
    expect((await response.json()).scope).toMatchObject({
      businessId: BUSINESS_A, venueId: VENUE_B1, role: "owner",
    });
    expect(client.relations.pilot_v1_approved_catalog.eq).toHaveBeenCalledWith("business_id", BUSINESS_A);
    expect(client.relations.pilot_v1_approved_catalog.eq).toHaveBeenCalledWith("venue_id", VENUE_B1);
  });

  it("selects the context when the ids arrive in upper case", async () => {
    const business = "abcdef00-0000-4000-8000-00000000abcd", venue = "abcdef00-0000-4000-8000-00000000dcba";
    const client = configuredClient({
      grants: { data: [venueGrant({ tenant_id: business, venue_id: venue })], error: null },
      businesses: { data: [{ id: business, name: "Business L" }], error: null },
      venues: { data: [{ id: venue, business_id: business, name: "Venue L" }], error: null },
    });
    createClientMock.mockResolvedValue(client);
    const response = await GET(request(`?businessId=${business.toUpperCase()}&venueId=${venue.toUpperCase()}`));
    expect(response.status).toBe(200);
    expect((await response.json()).scope).toMatchObject({ businessId: business, venueId: venue });
  });

  it("denies a claimed business/venue pair absent from RLS-derived contexts", async () => {
    const client = configuredClient();
    createClientMock.mockResolvedValue(client);
    const response = await GET(request(`?businessId=${BUSINESS_B}&venueId=${VENUE_B1}`));
    expect(response.status).toBe(403);
    expect(client.from).not.toHaveBeenCalledWith("pilot_v1_approved_catalog");
  });

  it("does not combine cost capability or query the cost overlay", async () => {
    const client = configuredClient({
      grants: { data: [venueGrant({ view_cost: true })], error: null },
    });
    createClientMock.mockResolvedValue(client);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).not.toMatch(/cost|currency|source/);
    expect(client.from).not.toHaveBeenCalledWith("pilot_v1_approved_catalog_cost");
  });

  it("returns unavailable when canonical scope data is inconsistent", async () => {
    createClientMock.mockResolvedValue(configuredClient({
      businesses: { data: null, error: { code: "PGRST116" } },
    }));
    expect((await GET(request())).status).toBe(503);
  });

  it("implements HEAD with the same status and no body", async () => {
    createClientMock.mockResolvedValue(configuredClient({ catalog: {
      data: [], error: null,
    } }));
    const response = await HEAD(request());
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("");
  });
});

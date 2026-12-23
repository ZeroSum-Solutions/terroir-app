// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/inventory-export.fixtures.test-helper";
import { encodeStockCursor } from "@/domains/custody/stock-page";
import { generateVenue, summaryPage, viewRows } from "@/adapters/pilot/stock-query/stock-venue.test-helper";
import { fakeScopeClient, fakeVenueGrant } from "@/test/fixtures/pilot-scope-client";
import { GET } from "./route";

const mock = vi.hoisted(() => ({ create: vi.fn(), fullRead: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
// The evidence Count adds has its own tests in count-evidence.test.ts.
vi.mock("@/adapters/pilot/count-evidence", () => ({ withCountEvidence: async (_client: unknown, _scope: unknown, stock: object) => stock }));
vi.mock("@/adapters/pilot/physical-stock", async () => {
  const actual = await vi.importActual<typeof import("@/adapters/pilot/physical-stock")>("@/adapters/pilot/physical-stock");
  return { ...actual, readPhysicalStock: mock.fullRead };
});

function setupAuthClient(options: { signedOut?: boolean; denied?: boolean; venue?: ReturnType<typeof generateVenue> } = {}) {
  const venue = options.venue ?? generateVenue(4, { lotsPerPackage: 4 });
  const tenantId = venue.businessId;
  const venueId = venue.venueId;
  const grant = fakeVenueGrant({
    actor_id: scope.actorId,
    tenant_id: tenantId,
    venue_id: venueId,
    can_view_catalog: !options.denied,
  });
  const baseClient = fakeScopeClient({
    user: options.signedOut ? null : { id: id(90) },
    grants: { data: options.denied ? [] : [grant], error: null },
    businesses: { data: [{ id: tenantId, name: "Cellar Biz" }], error: null },
    venues: { data: [{ id: venueId, business_id: tenantId, name: "Main Cellar" }], error: null },
  });

  const rpcCalls: unknown[] = [];
  const origFrom = baseClient.from;
  const client = {
    ...baseClient,
    from: vi.fn((table: string) => {
      if (table !== "pilot_stock_bottles") return origFrom(table);
      const calls: unknown[][] = [];
      const query: Record<string, unknown> = {};
      for (const method of ["select", "eq", "gt", "order", "range"]) {
        query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query; };
      }
      query.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve().then(() => {
          const pkgId = calls.find((c) => c[0] === "eq" && c[1] === "package_id")?.[2];
          const placeId = calls.find((c) => c[0] === "eq" && c[1] === "custody_location_id")?.[2];
          const afterBottleId = calls.find((c) => c[0] === "gt" && c[1] === "bottle_id")?.[2];
          const range = calls.find((c) => c[0] === "range");
          const from = Number(range?.[1] ?? 0);
          const to = Number(range?.[2] ?? 25);
          const rows = viewRows(venue)
            .filter((r) => r.package_id === pkgId
              && (placeId === undefined || r.custody_location_id === placeId)
              && (afterBottleId === undefined || r.bottle_id > String(afterBottleId)))
            .sort((a, b) => (a.bottle_id < b.bottle_id ? -1 : a.bottle_id > b.bottle_id ? 1 : 0));
          return { data: rows.slice(from, to + 1), error: null };
        }).then(resolve, reject);
      return query;
    }),
    rpc: vi.fn(async (fn: string, args: { p_after: string | null; p_limit: number }) => {
      rpcCalls.push({ fn, ...args });
      return { data: summaryPage(venue, args.p_after, args.p_limit), error: null };
    }),
  };
  mock.create.mockResolvedValue(client);
  return { client, venue, tenantId, venueId, rpcCalls, grant };
}

beforeEach(() => vi.resetAllMocks());

describe("GET /api/pilot/stock?mode=paged", () => {
  it("returns bounded paged summary via 1 RPC call per page, never calls readPhysicalStock, and sets no-store", async () => {
    const { tenantId, venueId, rpcCalls } = setupAuthClient();
    const res1 = await GET(new Request(`http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&limit=3`));
    expect(res1.status).toBe(200);
    expect(res1.headers.get("Cache-Control")).toBe("no-store");
    expect(res1.headers.get("Vary")).toBe("Cookie");
    const body1 = await res1.json();
    expect(body1.mode).toBe("paged");
    expect(body1.staleFingerprint).toBe(false);
    expect(body1.items).toHaveLength(3);
    expect(body1.items.every((item: { isDisplayRepresentativeOnly: boolean }) => item.isDisplayRepresentativeOnly)).toBe(true);
    expect(body1.nextCursor).toBeTruthy();
    expect(rpcCalls).toHaveLength(1);
    expect(mock.fullRead).not.toHaveBeenCalled();

    const res2 = await GET(new Request(
      `http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&limit=3&cursor=${encodeURIComponent(body1.nextCursor)}`,
    ));
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.staleFingerprint).toBe(false);
    expect(body2.items.length).toBeGreaterThan(0);
    expect(rpcCalls).toHaveLength(2);
    expect(mock.fullRead).not.toHaveBeenCalled();
  });

  it("returns 400 on malformed cursor or cross-scope cursor without invoking RPC", async () => {
    const { tenantId, venueId, rpcCalls } = setupAuthClient();
    const badRes = await GET(new Request(
      `http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&cursor=not.valid`,
    ));
    expect(badRes.status).toBe(400);
    expect(badRes.headers.get("Cache-Control")).toBe("no-store");
    expect(rpcCalls).toHaveLength(0);

    const otherVenueCursor = encodeStockCursor({
      businessId: tenantId,
      venueId: id(999),
      lastKey: `2:${id(55)}`,
      fingerprint: "a".repeat(32),
    });
    const crossRes = await GET(new Request(
      `http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&cursor=${encodeURIComponent(otherVenueCursor)}`,
    ));
    expect(crossRes.status).toBe(400);
    expect(await crossRes.text()).not.toContain(venueId);
    expect(rpcCalls).toHaveLength(0);

    const forgedStaticCursor = encodeStockCursor({
      businessId: tenantId,
      venueId,
      lastKey: `2:${id(55)}`,
      fingerprint: "a".repeat(32),
    }, "terroir:pilot-stock-cursor:v1");
    const forgedRes = await GET(new Request(
      `http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&cursor=${encodeURIComponent(forgedStaticCursor)}`,
    ));
    expect(forgedRes.status).toBe(400);
    expect(rpcCalls).toHaveLength(0);
  });

  it("returns staleFingerprint restart state when stock drifts between pages", async () => {
    const { tenantId, venueId, venue } = setupAuthClient();
    const res1 = await GET(new Request(`http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&limit=2`));
    const body1 = await res1.json();

    venue.balances[0].postingVersion += 1;
    const res2 = await GET(new Request(
      `http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&limit=2&cursor=${encodeURIComponent(body1.nextCursor)}`,
    ));
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.staleFingerprint).toBe(true);
    expect(body2.items).toEqual([]);
    expect(body2.nextCursor).toBeNull();
    expect(body2.fingerprint).not.toBe(body1.fingerprint);
  });

  it("returns exact bottles and paginates past bottle #25 with afterBottleId", async () => {
    const venue = generateVenue(9, { lotsPerPackage: 14 });
    const { tenantId, venueId } = setupAuthClient({ venue });
    const rows = viewRows(venue);
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.package_id, (counts.get(row.package_id) ?? 0) + 1);
    const targetPackageId = [...counts.entries()].find(([, n]) => n > 25)?.[0];
    expect(targetPackageId).toBeTruthy();
    const totalForPkg = counts.get(targetPackageId!)!;

    const res1 = await GET(new Request(
      `http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&packageId=${targetPackageId}&limit=25`,
    ));
    expect(res1.status).toBe(200);
    expect(res1.headers.get("Cache-Control")).toBe("no-store");
    const body1 = await res1.json();
    expect(body1.mode).toBe("paged");
    expect(body1.detail).toBe("exact-bottles");
    expect(body1.packageId).toBe(targetPackageId);
    expect(body1.bottles).toHaveLength(25);
    expect(body1.hasMore).toBe(true);
    expect(body1.nextAfterBottleId).toBe(body1.bottles[24].bottleId);
    expect(body1.bottles.every((b: { isDisplayRepresentativeOnly: boolean }) => b.isDisplayRepresentativeOnly === false)).toBe(true);

    const res2 = await GET(new Request(
      `http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&packageId=${targetPackageId}&limit=25&afterBottleId=${body1.nextAfterBottleId}`,
    ));
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.bottles.length).toBeGreaterThan(0);
    const combinedIds = [...body1.bottles, ...body2.bottles].map((b: { bottleId: string }) => b.bottleId);
    expect(new Set(combinedIds).size).toBe(combinedIds.length);
    expect(combinedIds.length).toBe(Math.min(totalForPkg, 50));
    expect(mock.fullRead).not.toHaveBeenCalled();
  });

  it("returns 401 when signed out and 403 when denied before touching RPC", async () => {
    const signedOut = setupAuthClient({ signedOut: true });
    const r401 = await GET(new Request(`http://localhost/api/pilot/stock?businessId=${signedOut.tenantId}&venueId=${signedOut.venueId}&mode=paged`));
    expect(r401.status).toBe(401);
    expect(r401.headers.get("Cache-Control")).toBe("no-store");
    expect(signedOut.rpcCalls).toHaveLength(0);

    const denied = setupAuthClient({ denied: true });
    const r403 = await GET(new Request(`http://localhost/api/pilot/stock?businessId=${denied.tenantId}&venueId=${denied.venueId}&mode=paged`));
    expect(r403.status).toBe(403);
    expect(r403.headers.get("Cache-Control")).toBe("no-store");
    expect(denied.rpcCalls).toHaveLength(0);
  });

  it("rejects invalid mode/limit with 400 and suppresses paged data if access is revoked mid-flight", async () => {
    const { tenantId, venueId, rpcCalls, grant, client } = setupAuthClient();
    const badMode = await GET(new Request(`http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=unknown`));
    expect(badMode.status).toBe(400);
    const badLimit = await GET(new Request(`http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&limit=500`));
    expect(badLimit.status).toBe(400);
    expect(rpcCalls).toHaveLength(0);

    client.rpc.mockImplementationOnce(async () => {
      Object.assign(grant, { revoked_at: "2026-10-16T12:00:00Z" });
      return { data: summaryPage(generateVenue(4), null, 5), error: null };
    });
    const revoked = await GET(new Request(`http://localhost/api/pilot/stock?businessId=${tenantId}&venueId=${venueId}&mode=paged&limit=5`));
    expect(revoked.status).toBe(403);
    expect(revoked.headers.get("Cache-Control")).toBe("no-store");
    expect(await revoked.text()).not.toContain("items");
  });
});

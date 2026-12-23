// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { fakeEvidenceDb } from "@/adapters/pilot/count-evidence.test-helper";
import { exportWorkspace, id, scope } from "@/domains/custody/inventory-export.fixtures.test-helper";
import { stockWorkspaceSchema } from "@/domains/custody/stock-read";
import { fakeScopeClient, fakeVenueGrant } from "@/test/fixtures/pilot-scope-client";
import { GET } from "./route";

const mock = vi.hoisted(() => ({ create: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
vi.mock("@/adapters/pilot/physical-stock", () => ({ readPhysicalStock: mock.read }));
beforeEach(() => vi.resetAllMocks());

const EMPTIED = id(700), RECEIPT = id(701);
/** The route with the real check behind it; only the database's answers are made up. */
async function read(options: Parameters<typeof fakeEvidenceDb>[1] = {}) {
  const owner = { owner_tenant_id: scope.tenantId, venue_id: scope.venueId }, stock = exportWorkspace();
  stock.lots.push({ ...stock.lots[0], lotId: EMPTIED, packageCount: 0, materializedCount: 0 });
  mock.read.mockResolvedValue(stock);
  const evidence = fakeEvidenceDb({
    physical_bottles: [{ id: id(710), ...owner, lot_id: EMPTIED, retired: true, status: "sealed", custody_location_id: id(799) },
      { id: id(711), ...owner, lot_id: stock.lots[0].lotId, retired: false, status: "sealed", custody_location_id: id(799) }],
    stock_lots: [{ id: EMPTIED, owner_tenant_id: scope.tenantId, disposition: { line: { venue_id: scope.venueId, receipt_id: RECEIPT } } }],
  }, options);
  const client = fakeScopeClient({ user: { id: id(90) }, grants: { data: [fakeVenueGrant({ actor_id: scope.actorId, tenant_id: scope.tenantId, venue_id: scope.venueId })], error: null },
    businesses: { data: [{ id: scope.tenantId, name: "Business" }], error: null }, venues: { data: [{ id: scope.venueId, business_id: scope.tenantId, name: "Venue" }], error: null } });
  const from = client.from.getMockImplementation() as (table: string) => unknown;
  client.from.mockImplementation(((table: string) => ["scope_grants", "tenants", "venues"].includes(table) ? from(table) : evidence.client.from(table)) as never);
  mock.create.mockResolvedValue(client);
  const response = await GET(new Request(`http://localhost/api/pilot/stock?businessId=${scope.tenantId}&venueId=${scope.venueId}`));
  expect(response.status).toBe(200);
  const body = stockWorkspaceSchema.parse(await response.json());
  return { unlisted: body.unlistedBottles, emptied: body.lots.find(lot => lot.lotId === EMPTIED)?.setUpBefore };
}

it("tells Count about an emptied delivery and a bottle at a place the read left out", async () => {
  expect(await read()).toEqual({ unlisted: 1, emptied: true });
});
it("still answers with stock when a check fails, and says that full coverage wasn’t checked", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await read({ failing: ["stock_balances"] })).toEqual({ unlisted: null, emptied: true }); log.mockRestore();
});

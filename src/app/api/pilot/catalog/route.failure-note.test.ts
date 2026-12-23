// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));
import { GET } from "./route";

const ID = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";
const GRANTS = [{ tenant_id: ID, tenant_kind: "business", scope_kind: "business_all", venue_id: null, role_label: "owner", can_view_catalog: true, revoked_at: null }];
const row = (index: number) => ({ approval_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, producer_name: "P", wine_name: "W",
  vintage_kind: "non_vintage", vintage_year: null, package_kind: "bottle", volume_ml: 750, country_code: "FR" });

/** A client whose tables answer fixed rows, or `fail` for the catalog view. */
function client(catalog: () => unknown, grants: () => unknown = () => ({ data: GRANTS, error: null })) {
  const answers: Record<string, () => unknown> = {
    scope_grants: grants,
    tenants: () => ({ data: [{ id: ID, name: "B" }], error: null }),
    venues: () => ({ data: [{ id: ID, name: "V", business_id: ID }], error: null }),
    pilot_v1_approved_catalog: catalog,
  };
  const query = (table: string) => {
    const chain: Record<string, unknown> = { then: (resolve: (value: unknown) => void) => resolve(answers[table]()) };
    for (const name of ["select", "eq", "is", "order", "range", "gt"]) chain[name] = () => chain;
    return chain;
  };
  return { auth: { getUser: async () => ({ data: { user: { id: ID } }, error: null }) }, from: query };
}

const sink = memorySink();
let server: Awaited<ReturnType<typeof serve>>;
let stop: () => void;
beforeEach(async () => {
  sink.records.length = 0;
  stop = observePilotFailures(sink);
  server = await serve((incoming) => GET(new Request(new URL(incoming.url ?? "/", "http://terroir.test"))));
});
afterEach(async () => { stop(); await server.close(); });

/** Three 503 answers with the same status that must not look the same in the record. */
describe("the catalog's distinct failures", () => {
  it.each([
    ["rows that do not match their schema", () => ({ data: [{ approval_id: 1 }], error: null }), "ZodError", "DATA_SHAPE_INVALID"],
    ["a refused read", () => ({ data: null, error: { code: "42501", message: "private" } }), "DatabaseError", "42501"],
    ["a cursor that does not move", () => ({ data: [row(1)], error: null }), "HandledFailureError", "CATALOG_CURSOR_STALLED"],
  ])("names %s", async (_, catalog, errorName, errorCode) => {
    mocks.create.mockResolvedValue(client(catalog));
    const response = await fetch(`${server.origin}/api/pilot/catalog`);
    expect(response.status).toBe(503);
    expect(sink.records).toMatchObject([{ route: "/api/pilot/catalog", errorName, errorCode }]);
  });

  it("names a refused read of the member's access, which this route makes itself", async () => {
    mocks.create.mockResolvedValue(client(() => ({ data: [], error: null }), () => ({ data: null, error: { code: "42501", message: "private" } })));
    expect((await fetch(`${server.origin}/api/pilot/catalog`)).status).toBe(503);
    expect(sink.records).toMatchObject([{ route: "/api/pilot/catalog", errorName: "DatabaseError", errorCode: "42501" }]);
  });
});

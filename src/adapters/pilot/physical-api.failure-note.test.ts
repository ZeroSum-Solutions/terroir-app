// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/pilot/scope-context", async (original) => ({ ...await original<object>(),
  resolvePilotScope: async () => ({ kind: "resolved", actorUserId: id(90), actorId: scope.actorId,
    context: { businessId: scope.tenantId, venueId: scope.venueId, businessName: "A", venueName: "A" } }) }));
import { physicalPost } from "./physical-api";

const BODY = JSON.stringify({ version: 1, actorUserId: id(90), scope, operationKey: id(20), action: "materialize", command: { version: 1, lotId: id(30) } });
const sink = memorySink();
let server: Awaited<ReturnType<typeof serve>>;
let stop: () => void;
beforeEach(async () => {
  sink.records.length = 0;
  stop = observePilotFailures(sink);
  server = await serve(() => physicalPost(new Request("http://terroir.test/api/pilot/service", { method: "POST", body: BODY }), ["materialize"]));
});
afterEach(async () => { stop(); await server.close(); });

/** After a receipt that does not match, stock may already have changed. It must not read as "the database was down". */
describe("a stock operation that could not be confirmed", () => {
  it.each([
    ["a receipt for another operation", () => ({ data: { version: 1, kind: "physical_materialize", ...scope, operationKey: id(99),
      lotId: id(30), bottleIds: [id(31)], replayed: false }, error: null }), "PHYSICAL_RECEIPT_MISMATCH", "PhysicalLedgerError", "PHYSICAL_RECEIPT_MISMATCH"],
    ["a database error with a code", () => ({ data: null, error: { code: "40P01", message: "private" } }), "PHYSICAL_UNAVAILABLE", "PhysicalLedgerError", "40P01"],
    ["an error with no code", () => ({ data: null, error: { message: "private" } }), "PHYSICAL_UNAVAILABLE", "PhysicalLedgerError", "PHYSICAL_UNAVAILABLE"],
    ["a mistake in the code", () => { throw new TypeError("private"); }, undefined, "TypeError", null],
  ])("names %s", async (_, answer, shown, errorName, errorCode) => {
    mocks.rpc.mockImplementation(async () => answer());
    const response = await fetch(`${server.origin}/api/pilot/service`, { method: "POST", body: BODY });
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe(shown);
    expect(sink.records).toMatchObject([{ errorName, errorCode }]);
    expect(JSON.stringify(sink.records)).not.toContain("private");
  });
});

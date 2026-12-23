// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/pilot/scope-context", async (original) => ({ ...await original<object>(),
  resolvePilotScope: async () => ({ kind: "resolved", actorUserId: id(90), actorId: scope.actorId,
    context: { businessId: scope.tenantId, venueId: scope.venueId, businessName: "A", venueName: "A" } }) }));
import { physicalPost } from "./physical-api";

const BODY = JSON.stringify({ version: 1, actorUserId: id(90), scope, operationKey: id(20), action: "materialize", command: { version: 1, lotId: id(30) } });
beforeEach(() => mocks.rpc.mockReset());

/** The database refuses a sealed count that can no longer be true (0191); the browser reads the code in the 409 body. */
describe("a count the database refuses with PT409", () => {
  it.each(["PHYSICAL_COUNT_STOCK_MOVED", "PHYSICAL_COUNT_SUPERSEDED"])("%s reaches the browser as a 409 with its code", async (message) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PT409", message } });
    const response = await physicalPost(new Request("http://terroir.test/api/pilot/service", { method: "POST", body: BODY }), ["materialize"]);
    expect(response.status).toBe(409);
    expect((await response.json() as { code: string }).code).toBe(message);
  });
});

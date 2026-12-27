// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { countRequestFromForm } from "@/domains/custody/count-attempt";
import { freshCountForm } from "@/domains/custody/count-form";
import type { CountSession } from "@/domains/custody/count-session";
import { id, scope } from "@/domains/custody/fixtures.test-helper";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/pilot/scope-context", async (original) => ({ ...await original<object>(),
  resolvePilotScope: async () => ({ kind: "resolved", actorUserId: id(90), actorId: scope.actorId,
    context: { businessId: scope.tenantId, venueId: scope.venueId, businessName: "A", venueName: "A" } }) }));
import { physicalPost } from "./physical-api";

const session: CountSession = { version: 2, kind: "count_session", sessionId: id(50), operationKey: id(51), scope, cutoff: "2026-12-11T23:00:00Z", bottles: [],
  lots: [{ lotId: id(202), custodyLocationId: id(31), packageCount: 6, postingVersion: 2 }],
  display: { bottles: [], lots: [{ lotId: id(202), custodyLocationId: id(31), locationLabel: "Rack", wineName: "Wine" }] },
  selector: { version: 2, bottleIds: [], lotLocations: [{ lotId: id(202), custodyLocationId: id(31) }] }, replayed: false };
const BODY = JSON.stringify(countRequestFromForm(freshCountForm(id(90), session), id(60)));
beforeEach(() => mocks.rpc.mockReset());

/** The database refuses a sealed count that can no longer be true (0191); the browser reads the code in the 409 body. */
describe("a count the database refuses with PT409", () => {
  it.each([["PHYSICAL_COUNT_STOCK_MOVED", "PT409"], ["PHYSICAL_COUNT_SUPERSEDED", "PT409"], ["PHYSICAL_COUNT_DELIVERY_REVERSED", "22023"]])("%s reaches the browser as a 409 with its code", async (message, errorCode) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: errorCode, message } });
    const response = await physicalPost(new Request("http://terroir.test/api/pilot/count", { method: "POST", body: BODY }), ["count"]);
    expect(mocks.rpc).toHaveBeenCalledWith("pilot_commit_count", expect.objectContaining({ p_command: expect.objectContaining({ kind: "physical_count" }) }));
    expect(response.status).toBe(409);
    expect((await response.json() as { code: string }).code).toBe(message);
  });
});

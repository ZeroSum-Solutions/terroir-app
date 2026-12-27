// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { accessTables, SCOPE, venueClient } from "@/adapters/pilot/brief/venue-rows.test-helper";
import { loadBrief } from "@/app/pilot/today/advisory/advisory-api";
import { FAKE_BUSINESS_B, FAKE_VENUE_B1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import * as route from "./route";

const mock = vi.hoisted(() => ({ create: vi.fn(), summary: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
vi.mock("@/adapters/pilot/stock-query/stock-summary", () => ({ readStockSummary: mock.summary }));

const HERE = { businessId: SCOPE.tenantId, venueId: SCOPE.venueId };
const answers: Response[] = [];
beforeEach(() => {
  answers.length = 0;
  mock.create.mockResolvedValue(venueClient({ ...accessTables({ can_count: true }).tables, pilot_count_sessions: [], pilot_count_reconciliations: [] }).client);
  mock.summary.mockReset().mockResolvedValue({ bottles: [], lots: [], observation: { startedAt: "2026-12-22T17:59:58.000Z", completedAt: "2026-12-22T17:59:59.000Z", consistency: "multiquery" } });
  // The screen's own request reaches the route, with nothing written by hand in between.
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const response = await route.GET(new Request(`http://localhost${url}`, init));
    answers.push(response.clone());
    return response;
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("the /api/pilot/brief route", () => {
  it("answers GET only", () => expect(Object.keys(route)).toEqual(["GET"]));

  it("gives Today advice it can read", async () => {
    const load = await loadBrief(HERE);
    expect(answers[0].status).toBe(200);
    expect(load).toEqual({ kind: "loaded", brief: (await answers[0].json()).brief });
    expect(load).toMatchObject({ brief: { sources: { count_overdue: "ready", variance: "not_permitted" } } });
  });

  it("refuses a signed-out person and a venue the person has no access to", async () => {
    expect(await loadBrief({ businessId: FAKE_BUSINESS_B, venueId: FAKE_VENUE_B1 })).toEqual({ kind: "unavailable" });
    mock.create.mockResolvedValue(fakeScopeClient({ user: null }));
    expect(await loadBrief(HERE)).toEqual({ kind: "unavailable" });
    expect(answers.map((answer) => answer.status)).toEqual([403, 401]);
    expect(mock.summary).not.toHaveBeenCalled();
  });
});

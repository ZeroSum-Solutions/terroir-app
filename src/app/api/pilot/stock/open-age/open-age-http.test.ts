// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { accessTables, id, located, openEvent, SCOPE, venueClient } from "@/adapters/pilot/brief/venue-rows.test-helper";
import { openBottleAgesSchema } from "@/domains/custody/open-bottle-age";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";
import { openAgeRoute } from "./open-age-http";

const mock = vi.hoisted(() => ({ create: vi.fn(), summary: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
vi.mock("@/adapters/pilot/stock-query/stock-summary", () => ({ readStockSummary: mock.summary }));

const request = () => new Request(`http://localhost/api/pilot/stock/open-age?businessId=${SCOPE.tenantId}&venueId=${SCOPE.venueId}`);
const stock = { bottles: [located(101, "open", 300), located(102, "open", 300), located(103, "open", 300), located(104, "closed", 0)], lots: [] };

function signIn(failing: string[] = []) {
  const { grant, tables } = accessTables();
  mock.create.mockResolvedValue(venueClient({ ...tables, physical_stock_events: [openEvent(1, 102, "2020-01-01T00:00:00Z"), openEvent(2, 101, new Date().toISOString())] }, { failing }).client);
  return grant;
}
beforeEach(() => { vi.resetAllMocks(); mock.summary.mockResolvedValue(stock); });

describe("GET /api/pilot/stock/open-age", () => {
  it("lists open bottles only, longest open first, with a missing opening left unknown", async () => {
    signIn();
    const response = await openAgeRoute(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = openBottleAgesSchema.parse(await response.json());
    expect(body.bottles.map((row) => [row.bottleId, row.state])).toEqual([[id(102), "check"], [id(101), "recent"], [id(103), "unknown"]]);
  });

  it("releases nothing when venue access is taken away during the read", async () => {
    const grant = signIn();
    mock.summary.mockImplementation(async () => { grant.revoked_at = "2026-12-22T18:00:00Z"; return stock; });
    const response = await openAgeRoute(request());
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(id(102));
  });

  it("answers 503 in plain words when the ledger can't be read", async () => {
    signIn(["physical_stock_events"]);
    const response = await openAgeRoute(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: "How long bottles have been open can't be read right now." });
  });

  it("puts the error behind a 503 in the failure record", async () => {
    const sink = memorySink();
    const stop = observePilotFailures(sink);
    const server = await serve(() => openAgeRoute(request()));
    signIn(["physical_stock_events"]);
    expect((await fetch(`${server.origin}/api/pilot/stock/open-age`)).status).toBe(503);
    stop();
    await server.close();
    expect(sink.records).toMatchObject([{ errorName: "OpenBottleAgeError" }]);
  });
});

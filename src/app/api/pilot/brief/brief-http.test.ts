// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { accessTables, countSession, id, located, openEvent, SCOPE, sealedLot, venueClient, type Row } from "@/adapters/pilot/brief/venue-rows.test-helper";
import { briefResponseSchema } from "@/domains/agents/brief";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";
import { FAKE_BUSINESS_B, FAKE_USER, FAKE_VENUE_B1 } from "@/test/fixtures/pilot-scope-client";
import { briefRoute } from "./brief-http";

const mock = vi.hoisted(() => ({ create: vi.fn(), summary: vi.fn(), variance: vi.fn(), runningLow: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
vi.mock("@/adapters/pilot/stock-query", () => ({ readStockSummary: mock.summary }));
vi.mock("@/adapters/pilot/brief/running-low", () => ({ readRunningLow: mock.runningLow }));
vi.mock("@/adapters/pilot/reconciliation", () => ({ readLiveReconciliationWindow: mock.variance }));

const request = () => new Request(`http://localhost/api/pilot/brief?businessId=${SCOPE.tenantId}&venueId=${SCOPE.venueId}`);
const view = {
  status: "available", posIncluded: true, windowSource: "count_sessions", cutoff: "2020-01-02T00:00:00.000000Z", inputSha256: "a".repeat(64),
  packages: [{ status: "available", packageId: id(50), label: "SECRET_GAP", counted: 500, unexplained: -200, count: { countedAt: "2020-01-02T00:00:00.000000Z" },
    window: { openingAt: "2020-01-01T00:00:00.000000Z", cutoff: "2020-01-02T00:00:00.000000Z", openingBasis: "count", openingSessionIds: [id(300)], closingSessionIds: [id(301)] } }],
};

const low = {
  key: "running_low:venue:one", kind: "running_low", title: "1 wine is below the number you keep", detail: "Only sealed stock counts. Nothing is ordered for you.",
  evidence: [{ subjectId: id(60), label: "SECRET_LEVEL", detail: "2 sealed bottles left, you keep at least 6 · 4 short", at: { label: "Checked", time: "2026-12-22T18:00:00.000Z" } }],
  observedAt: "2026-12-22T18:00:00.000Z", action: { label: "Open Service", path: "/pilot/service" },
};

function signIn(capabilities: Row, failing: string[] = [], alsoGranted: Row[] = []) {
  const { grant, tables } = accessTables(capabilities);
  const { client } = venueClient({
    ...tables, scope_grants: [grant, ...alsoGranted.map((extra, n) => ({ ...grant, id: id(901 + n), ...extra }))],
    physical_stock_events: [openEvent(1, 101, "2020-01-01T00:00:00Z"), openEvent(2, 101, "2020-01-01T00:00:00Z", { owner_tenant_id: FAKE_BUSINESS_B, venue_id: FAKE_VENUE_B1 })],
    pilot_count_sessions: [countSession(301, "2020-01-02T00:00:00Z"), countSession(302, "2026-12-22T00:00:00Z", { owner_tenant_id: FAKE_BUSINESS_B, venue_id: FAKE_VENUE_B1 })],
    pilot_count_reconciliations: [{ session_id: id(301) }, { session_id: id(302) }],
  }, { failing });
  mock.create.mockResolvedValue(client);
  return grant;
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.summary.mockResolvedValue({ bottles: [located(101, "open", 300)], lots: [sealedLot(6)], observation: { startedAt: "2026-12-22T17:59:58.000Z", completedAt: "2026-12-22T17:59:59.000Z", consistency: "multiquery" } });
  mock.variance.mockResolvedValue(view);
  mock.runningLow.mockResolvedValue(low);
});

describe("GET /api/pilot/brief", () => {
  it("answers with the cards this person's role includes, uncached", async () => {
    signIn({ can_reconcile_pos: true, can_service: true, can_count: true });
    const response = await briefRoute(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = briefResponseSchema.parse(await response.json());
    expect(body.actorUserId).toBe(FAKE_USER);
    expect(body.scope).toEqual(SCOPE);
    expect(body.brief.cards.map((card) => card.kind)).toEqual(["variance", "open_too_long", "count_overdue"]);
    // The other business counted today; this venue's own old count is the one that is used.
    expect(body.brief.cards[2].evidence[0].subjectId).toBe(id(301));
    expect(JSON.stringify(body)).not.toContain(FAKE_BUSINESS_B);
  });

  it("holds no variance data for someone without sales access", async () => {
    signIn({ can_service: true });
    const text = await (await briefRoute(request())).text();
    expect(text).not.toContain("SECRET_GAP");
    expect(mock.variance).not.toHaveBeenCalled();
    expect(briefResponseSchema.parse(JSON.parse(text)).brief.sources).toEqual({ variance: "not_permitted", open_too_long: "ready", running_low: "not_permitted", count_overdue: "not_permitted" });
  });

  it("answers owners and managers with the wines running low", async () => {
    signIn({ can_manage_places: true });
    const response = await briefRoute(request());
    expect(response.status).toBe(200);
    const { brief } = briefResponseSchema.parse(await response.json());
    expect(brief.cards).toEqual([low]);
    expect(brief.sources.running_low).toBe("ready");
  });

  it("never adds the two permissions of two grants together", async () => {
    signIn({ can_manage_places: true, can_view_catalog: false }, [], [{ scope_kind: "business_all", venue_id: null, can_manage_places: false, can_view_catalog: true }]);
    const text = await (await briefRoute(request())).text();
    expect(text).not.toContain("SECRET_LEVEL");
    expect(mock.runningLow).not.toHaveBeenCalled();
    expect(briefResponseSchema.parse(JSON.parse(text)).brief.sources.running_low).toBe("not_permitted");
  });

  it("releases no level when the right to set one is taken away while stock is read", async () => {
    const grant = signIn({ can_manage_places: true });
    mock.runningLow.mockImplementation(async () => { Object.assign(grant, { can_manage_places: false }); return low; });
    const response = await briefRoute(request());
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("SECRET_LEVEL");
  });

  it("answers 200 with a named gap when one source fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    signIn({ can_service: true, can_count: true }, ["physical_stock_events"]);
    const response = await briefRoute(request());
    expect(response.status).toBe(200);
    const { brief } = briefResponseSchema.parse(await response.json());
    expect(brief.sources.open_too_long).toBe("unavailable");
    expect(brief.cards.map((card) => card.kind)).toEqual(["count_overdue"]);
    // The answer is a 200, so without this line a source that always fails would leave no trace.
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toMatchObject([{ route: "/api/pilot/brief", operation: "GET", errorName: "OpenBottleAgeError" }]);
    log.mockRestore();
  });

  it.each([
    ["venue access", { revoked_at: "2026-12-22T18:00:00Z" }],
    ["sales access", { can_reconcile_pos: false }],
    ["service access", { can_service: false }],
    ["count access", { can_count: false }],
    ["owner or manager access", { can_manage_places: false }],
  ])("releases nothing when %s is taken away during the read", async (_name, change) => {
    const grant = signIn({ can_reconcile_pos: true, can_service: true, can_count: true, can_manage_places: true });
    mock.variance.mockImplementation(async () => { Object.assign(grant, change); return view; });
    const response = await briefRoute(request());
    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).not.toContain("SECRET_GAP");
  });

  it("answers 503 in plain words when permissions can't be read", async () => {
    signIn({ can_service: "yes" });
    const response = await briefRoute(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: "Suggestions can't be checked right now." });
  });

  it("puts the error behind a 503 in the failure record, once and without its text", async () => {
    const sink = memorySink();
    const stop = observePilotFailures(sink);
    const server = await serve(() => briefRoute(request()));
    mock.create.mockRejectedValue(Object.assign(new Error("SECRET_TEXT"), { name: "AuthRetryableFetchError" }));
    expect((await fetch(`${server.origin}/api/pilot/brief`)).status).toBe(503);
    stop();
    await server.close();
    expect(sink.records).toMatchObject([{ errorName: "AuthRetryableFetchError" }]);
    expect(JSON.stringify(sink.records)).not.toContain("SECRET_TEXT");
  });
});

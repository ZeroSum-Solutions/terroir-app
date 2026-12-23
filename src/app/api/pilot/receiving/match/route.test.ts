// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadMatches } from "@/app/pilot/receiving/delivery-list/match-api";
import { deliveryCandidate, deliveryId as id, deliveryScope } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";
import { FAKE_BUSINESS_A, FAKE_BUSINESS_B, FAKE_USER, FAKE_VENUE_A1, FAKE_VENUE_B1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import * as route from "./route";

const mock = vi.hoisted(() => ({ create: vi.fn(), listApproved: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
vi.mock("@/adapters/pilot/receiving-catalog", () => ({ createApprovedCatalogAdapter: () => ({ listApproved: mock.listApproved }) }));

const HERE = { ...deliveryScope, businessName: "Business", venueName: "Venue", role: "staff", actorUserId: FAKE_USER, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
const ROWS = [{ id: id(10), text: "Same producer Same label 2019 750 ml bottle", verbatim: true }];
const statuses: number[] = [];
beforeEach(() => {
  statuses.length = 0;
  mock.create.mockResolvedValue(fakeScopeClient());
  mock.listApproved.mockReset().mockResolvedValue([{ ...deliveryCandidate, vintageKind: "year", vintageYear: 2019, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1, releaseId: id(20), wineId: id(21), producerId: id(22) }]);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The screen's own request reaches the route, with nothing written by hand in between. */
function connect() {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const response = await route.POST(new Request(`http://localhost${url}`, init));
    statuses.push(response.status);
    return response;
  }));
}

describe("the /api/pilot/receiving/match route", () => {
  it("answers POST only", () => expect(Object.keys(route)).toEqual(["POST"]));

  it("gives the delivery screen suggestions it can read", async () => {
    connect();
    const matches = await loadMatches(HERE, ROWS);
    expect(statuses).toEqual([200]);
    expect(matches?.get(id(10))).toMatchObject({ preselected: true, suggestions: [{ differs: [], confirmable: true, candidate: { packageId: deliveryCandidate.packageId } }] });
  });

  it("refuses a signed-out person and a venue the person has no access to, before reading the catalog", async () => {
    connect();
    expect(await loadMatches({ ...HERE, businessId: FAKE_BUSINESS_B, venueId: FAKE_VENUE_B1 }, ROWS)).toBeNull();
    mock.create.mockResolvedValue(fakeScopeClient({ user: null }));
    expect(await loadMatches(HERE, ROWS)).toBeNull();
    expect(statuses).toEqual([403, 401]);
    expect(mock.listApproved).not.toHaveBeenCalled();
  });

  it("puts the error behind a 503 in the failure record", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mock.listApproved.mockRejectedValue(new TypeError("private detail"));
    const sink = memorySink();
    const stop = observePilotFailures(sink);
    const server = await serve(() => route.POST(new Request("http://localhost/api/pilot/receiving/match", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows: ROWS }) })));
    expect((await fetch(`${server.origin}/api/pilot/receiving/match`, { method: "POST" })).status).toBe(503);
    stop();
    await server.close();
    expect(sink.records).toMatchObject([{ route: "/api/pilot/receiving/match", errorName: "TypeError" }]);
    expect(JSON.stringify(sink.records)).not.toContain("private detail");
  });
});

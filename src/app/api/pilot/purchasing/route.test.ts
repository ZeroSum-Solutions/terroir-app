// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, NOW, OTHER_VENUE, VENUE, venueClient, type VenueOptions } from "@/adapters/pilot/purchasing/venue.fixtures.test-helper";
import { purchasingResponseSchema } from "@/domains/analytics/market/history";
import { observePilotFailures } from "@/lib/observability/failure-observer";
import { memorySink } from "@/lib/observability/failure-report";
import { serve } from "@/lib/observability/observed-server.test-helper";
import { fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import * as route from "./route";

const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));

const request = (venueId = VENUE) => new Request(`http://localhost/api/pilot/purchasing?businessId=${BUSINESS}&venueId=${venueId}&windowDays=28`);
function signIn(options: VenueOptions = {}) {
  const venue = venueClient(options);
  mock.create.mockResolvedValue(venue.client);
  return venue;
}
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the /api/pilot/purchasing route", () => {
  it("answers GET only", () => expect(Object.keys(route)).toEqual(["GET"]));

  it("answers with the venue's figures", async () => {
    signIn();
    const response = await route.GET(request());
    expect(response.status).toBe(200);
    expect(purchasingResponseSchema.parse(await response.json())).toMatchObject({ status: "available", window: { days: 28 }, scope: { venueId: VENUE } });
  });

  it("refuses a signed-out person and a venue the person has no access to, before reading stock", async () => {
    const venue = signIn();
    expect((await route.GET(request(OTHER_VENUE))).status).toBe(403);
    expect(venue.tablesRead()).not.toContain("physical_stock_events");
    mock.create.mockResolvedValue(fakeScopeClient({ user: null }));
    expect((await route.GET(request())).status).toBe(401);
  });

  it("names the error behind a 503 in the failure record", async () => {
    signIn({ errors: { stock_lots: { message: "down" } } });
    const sink = memorySink();
    const stop = observePilotFailures(sink);
    const server = await serve(() => route.GET(request()));
    expect((await fetch(`${server.origin}/api/pilot/purchasing`)).status).toBe(503);
    stop();
    await server.close();
    expect(sink.records).toMatchObject([{ route: "/api/pilot/purchasing", errorName: "PurchasingReadError", errorCode: "READ_UNAVAILABLE" }]);
  });
});

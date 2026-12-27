// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessTables, id, located, openEvent, SCOPE, venueClient } from "@/adapters/pilot/brief/venue-rows.test-helper";
import { openBottleAgesSchema } from "@/domains/custody/open-bottle-age";
import { FAKE_BUSINESS_B, FAKE_VENUE_B1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import * as route from "./route";

const mock = vi.hoisted(() => ({ create: vi.fn(), summary: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
vi.mock("@/adapters/pilot/stock-query/stock-summary", () => ({ readStockSummary: mock.summary }));

const get = (businessId: string = SCOPE.tenantId, venueId: string = SCOPE.venueId) =>
  route.GET(new Request(`http://localhost/api/pilot/stock/open-age?businessId=${businessId}&venueId=${venueId}`));
beforeEach(() => {
  mock.create.mockResolvedValue(venueClient({ ...accessTables().tables, physical_stock_events: [openEvent(1, 101, "2020-01-01T00:00:00Z")] }).client);
  mock.summary.mockReset().mockResolvedValue({ bottles: [located(101, "open", 300)], lots: [] });
});

describe("the /api/pilot/stock/open-age route", () => {
  it("answers GET only", () => expect(Object.keys(route)).toEqual(["GET"]));

  it("lists this venue's open bottles", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(openBottleAgesSchema.parse(await response.json()).bottles).toMatchObject([{ bottleId: id(101), state: "check" }]);
  });

  it("refuses a signed-out person and a venue the person has no access to, before reading stock", async () => {
    expect((await get(FAKE_BUSINESS_B, FAKE_VENUE_B1)).status).toBe(403);
    mock.create.mockResolvedValue(fakeScopeClient({ user: null }));
    expect((await get()).status).toBe(401);
    expect(mock.summary).not.toHaveBeenCalled();
  });
});

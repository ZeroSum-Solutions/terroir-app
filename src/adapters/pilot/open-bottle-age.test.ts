// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_BUSINESS_B, FAKE_VENUE_B1 } from "@/test/fixtures/pilot-scope-client";
import { id, located, openEvent, SCOPE, venueClient } from "./brief/venue-rows.test-helper";
import { readBottleOpenings, readOpenBottleOpenings } from "./open-bottle-age";

const mock = vi.hoisted(() => ({ summary: vi.fn(), full: vi.fn() }));
vi.mock("./stock-query/stock-summary", () => ({ readStockSummary: mock.summary }));
vi.mock("./physical-stock", () => ({ readPhysicalStock: mock.full }));
beforeEach(() => vi.resetAllMocks());

describe("bottle openings", () => {
  it("gives each bottle its own opening and ignores every other kind of event", async () => {
    const { client } = venueClient({ physical_stock_events: [
      openEvent(1, 101, "2026-12-15T20:00:00.123456+00:00"),
      openEvent(2, 101, "2026-12-20T20:00:00Z", { event_kind: "pour" }),
      openEvent(3, 101, "2026-12-21T20:00:00Z", { event_kind: "undo" }),
      openEvent(4, 102, "2026-12-21T09:00:00Z"),
      openEvent(5, 199, "2026-12-01T09:00:00Z"),
    ] });
    expect(await readBottleOpenings(client, SCOPE, [id(101), id(102), id(103)])).toEqual([
      { bottleId: id(101), openedAt: "2026-12-15T20:00:00.123456+00:00" },
      { bottleId: id(102), openedAt: "2026-12-21T09:00:00Z" },
      { bottleId: id(103), openedAt: null },
    ]);
  });

  it("reads past a short page and past one request's worth of bottles", async () => {
    const bottles = Array.from({ length: 250 }, (_, n) => 1000 + n);
    const { client } = venueClient({ physical_stock_events: bottles.map((bottle, n) => openEvent(5000 + n, bottle, "2026-12-20T09:00:00Z")) }, { rowCap: 30 });
    const openings = await readBottleOpenings(client, SCOPE, bottles.map(id));
    expect(openings).toHaveLength(250);
    expect(openings.every((row) => row.openedAt === "2026-12-20T09:00:00Z")).toBe(true);
  });

  it("makes no request when nothing is open", async () => {
    const { client, calls } = venueClient({});
    expect(await readBottleOpenings(client, SCOPE, [])).toEqual([]);
    expect(calls).toEqual([]);
  });

  it.each([
    ["another business", { owner_tenant_id: FAKE_BUSINESS_B }],
    ["another venue", { venue_id: FAKE_VENUE_B1 }],
    ["a bottle that was not asked for", { bottle_id: id(555) }],
  ])("fails when the database returns a row for %s", async (_name, overrides) => {
    const { client } = venueClient({ physical_stock_events: [openEvent(1, 101, "2026-12-15T20:00:00Z", overrides)] }, { ignoreFilters: true });
    await expect(readBottleOpenings(client, SCOPE, [id(101)])).rejects.toThrow("open_age_scope_mismatch");
  });

  it("fails instead of calling a failed read unknown", async () => {
    const { client } = venueClient({}, { failing: ["physical_stock_events"] });
    await expect(readBottleOpenings(client, SCOPE, [id(101)])).rejects.toThrow("open_age_read_unavailable");
  });

  it("covers bottles that are open now, and uses the full stock read where the summary is missing", async () => {
    const stock = { bottles: [located(101, "open", 0), located(102, "sealed", 750), located(103, "closed", 0)], lots: [], observation: {} };
    const { client } = venueClient({ physical_stock_events: [101, 102, 103].map((bottle, n) => openEvent(n + 1, bottle, "2026-12-20T09:00:00Z")) });
    mock.summary.mockResolvedValueOnce(stock);
    expect(await readOpenBottleOpenings(client, SCOPE)).toEqual([{ bottleId: id(101), openedAt: "2026-12-20T09:00:00Z" }]);
    expect(mock.full).not.toHaveBeenCalled();
    mock.summary.mockResolvedValueOnce(null);
    mock.full.mockResolvedValueOnce(stock);
    expect(await readOpenBottleOpenings(client, SCOPE)).toHaveLength(1);
  });
});

// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ACTOR, BUSINESS, daysAgo, grant, id, lotRow, NOW, OTHER_VENUE, pourRow, USER, VENUE, venueClient, type VenueOptions,
} from "@/adapters/pilot/purchasing/venue.fixtures.test-helper";
import { MAX_EVENTS, MAX_RECEIPT_ROWS } from "@/adapters/pilot/purchasing/ledger-rows";
import { purchasingResponseSchema } from "@/domains/analytics/market/history";
import { purchasingGet } from "./purchasing-http";

const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const SELECTED = `businessId=${BUSINESS}&venueId=${VENUE}`;
async function get(options: VenueOptions = {}, query = SELECTED) {
  const venue = venueClient(options);
  mock.create.mockResolvedValue(venue.client);
  const response = await purchasingGet(new Request(`http://localhost/api/pilot/purchasing?${query}`));
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return { venue, response, body: await response.json() };
}

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  return value && typeof value === "object" ? Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]) : [];
}

describe("purchasingGet", () => {
  it("answers with the venue's figures and cost for a caller who may see cost", async () => {
    const { response, body } = await get();
    expect(response.status).toBe(200);
    expect(purchasingResponseSchema.parse(body)).toMatchObject({
      status: "available", actorUserId: USER, scope: { actorId: ACTOR, tenantId: BUSINESS, venueId: VENUE },
      context: { businessName: "Business", venueName: "Venue" }, window: { days: 28 }, asOf: daysAgo(0),
      rows: [{ usageMl: 280, daysOfSupply: { state: "known", days: 300 }, cost: { state: "no_comparison" } }],
    });
  });

  it("gives no cost key at any depth and sends no cost query without the cost grant", async () => {
    const { venue, response, body } = await get({ tables: { scope_grants: [grant({ view_cost: false })] } });
    expect(response.status).toBe(200);
    expect(body.rows).toHaveLength(1);
    expect(keysOf(body).filter((key) => /cost|currency|minor|amount|price/i.test(key))).toEqual([]);
    expect(venue.tablesRead()).not.toContain("stock_receipt_costs");
  });

  it("takes 7, 28 or 90 days and refuses anything else before reading", async () => {
    expect((await get({}, `${SELECTED}&windowDays=7`)).body.window).toEqual({ days: 7, start: daysAgo(7), end: daysAgo(0) });
    expect((await get({}, `${SELECTED}&windowDays=90`)).body.window.days).toBe(90);
    for (const bad of ["windowDays=30", "windowDays=07", "windowDays=", "windowDays=7&windowDays=28", "windowDays=7.0", "includeCost=true"]) {
      const { venue, response } = await get({}, `${SELECTED}&${bad}`);
      expect(response.status).toBe(400);
      expect(venue.tablesRead()).not.toContain("physical_stock_events");
    }
  });

  it("denies a caller with no session, no grant or another venue", async () => {
    const venue = venueClient();
    vi.mocked(venue.client.auth.getUser).mockResolvedValue({ data: { user: null }, error: null } as never);
    mock.create.mockResolvedValue(venue.client);
    expect((await purchasingGet(new Request(`http://localhost/api/pilot/purchasing?${SELECTED}`))).status).toBe(401);
    expect((await get({ tables: { scope_grants: [] } })).response.status).toBe(403);
    const other = await get({}, `businessId=${BUSINESS}&venueId=${OTHER_VENUE}`);
    expect(other.response.status).toBe(403);
    expect(other.venue.tablesRead()).not.toContain("physical_stock_events");
  });

  it("denies when venue access is revoked during the reads", async () => {
    const { response, body } = await get({ onRead: (table, tables) => {
      if (table === "stock_receipt_costs") tables.scope_grants = [grant({ revoked_at: daysAgo(0) })];
    } });
    expect(response.status).toBe(403);
    expect(Object.keys(body)).toEqual(["message"]);
  });

  it("denies when only cost access is revoked during the reads", async () => {
    const { response, body } = await get({ onRead: (table, tables) => {
      if (table === "stock_receipt_costs") tables.scope_grants = [grant({ view_cost: false })];
    } });
    expect(response.status).toBe(403);
    expect(body).toEqual({ message: "Your access to cost changed. Open purchasing again." });
  });

  it("denies when cost access is revoked before a repeated read", async () => {
    const { response, body } = await get({ onRead: (table, tables) => {
      if (table !== "pilot_stock_summary" || tables.physical_stock_events.length > 1) return;
      tables.physical_stock_events.push(pourRow(2, 100, 0));
      tables.scope_grants = [grant({ view_cost: false })];
    } });
    expect(response.status).toBe(403);
    expect(body).toEqual({ message: "Your access to cost changed. Open purchasing again." });
  });

  it("says plainly that there is too much history and sends no rows", async () => {
    const events = Array.from({ length: MAX_EVENTS + 1 }, (_, n) => ({ ...pourRow(1, 1, 1), id: id(100_000 + n) }));
    const { response, body } = await get({ tables: { physical_stock_events: events } });
    expect(response.status).toBe(200);
    expect(purchasingResponseSchema.parse(body)).toMatchObject({ status: "unavailable", reason: "too_much_history" });
    expect(body.message).toContain("A shorter period may work.");
    expect(body).not.toHaveProperty("rows");
  });

  it("suggests no shorter period when the deliveries themselves are too many", async () => {
    const lots = Array.from({ length: MAX_RECEIPT_ROWS + 1 }, (_, n) => ({ ...lotRow(), id: id(100_000 + n) }));
    expect((await get({ tables: { stock_lots: lots } })).body)
      .toMatchObject({ reason: "too_much_history", message: "There is too much history here to add up in one go, so no figures are shown." });
  });

  it("asks to try again when the records keep changing during the read", async () => {
    let n = 10;
    const { response, body } = await get({ onRead: (table, tables) => {
      if (table === "pilot_stock_summary") tables.physical_stock_events.push(pourRow(n++, 100, 0));
    } });
    expect(response.status).toBe(200);
    expect(purchasingResponseSchema.parse(body)).toMatchObject({ status: "unavailable", reason: "records_changed",
      message: "The stock records changed while they were being added up, so no figures are shown. Try again." });
    expect(body).not.toHaveProperty("rows");
  });

  it("answers 503 without detail when a read fails or a row belongs to another venue", async () => {
    const failed = await get({ errors: { stock_lots: { message: "SECRET" } } });
    const crossed = await get({ leaky: ["physical_stock_events"],
      tables: { physical_stock_events: [{ ...pourRow(1, 100, 1), venue_id: OTHER_VENUE }] } });
    for (const { response, body } of [failed, crossed]) {
      expect(response.status).toBe(503);
      expect(body).toEqual({ message: "Purchasing figures are temporarily unavailable. Try again." });
    }
  });
});

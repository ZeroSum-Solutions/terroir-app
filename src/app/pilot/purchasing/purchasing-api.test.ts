// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACTOR, BUSINESS, grant, id, NOW, VENUE, venueClient, type VenueOptions } from "@/adapters/pilot/purchasing/venue.fixtures.test-helper";
import { purchasingGet } from "@/app/api/pilot/purchasing/purchasing-http";
import { loadPurchasing, purchasingHref, READ_LIMIT_MS } from "./purchasing-api";
import { figures, OTHER_VENUE, row, withheld } from "./purchasing.fixtures.test-helper";

const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));

const SCOPE = { businessId: BUSINESS, venueId: VENUE };
const SECOND_VENUE = id(9);
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The real handler answers, over a synthetic venue. */
function serve(options: VenueOptions = {}, signedIn = true) {
  const venue = venueClient(options);
  if (!signedIn) vi.mocked(venue.client.auth.getUser).mockResolvedValue({ data: { user: null }, error: null } as never);
  mock.create.mockResolvedValue(venue.client);
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => purchasingGet(new Request(`http://localhost${url}`, init))));
}
const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

describe("loadPurchasing against the real handler", () => {
  it("reads the figures, with cost only for someone who may see it", async () => {
    serve();
    expect(await loadPurchasing(SCOPE, 7)).toMatchObject({ kind: "loaded", data: { window: { days: 7 }, scope: { actorId: ACTOR }, rows: [{ usageMl: 280, cost: { state: "no_comparison" } }] } });
    serve({ tables: { scope_grants: [grant({ view_cost: false })] } });
    const load = await loadPurchasing(SCOPE, 28);
    expect(load.kind === "loaded" && load.data.rows.every((item) => !("cost" in item))).toBe(true);
  });

  it("tells signed out, no access and changed access apart", async () => {
    serve({}, false);
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "signed-out" });
    serve({ tables: { scope_grants: [] } });
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "denied" });
    serve({ onRead: (table, tables) => { if (table === "stock_receipt_costs") tables.scope_grants = [grant({ view_cost: false })]; } });
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "access-changed", message: "Your access to cost changed. Open purchasing again." });
  });

  it("offers the venues when none is chosen and there are several", async () => {
    serve({ tables: { scope_grants: [grant({ scope_kind: "business_all", venue_id: null })],
      venues: [VENUE, SECOND_VENUE].map((venue, n) => ({ id: venue, business_id: BUSINESS, name: `Venue ${n}`, archived_at: null })) } });
    expect(await loadPurchasing(undefined, 28)).toMatchObject({ kind: "choices", contexts: [{ venueId: VENUE }, { venueId: SECOND_VENUE }] });
  });

  it("says a broken link and a failed read are neither figures nor an empty venue", async () => {
    serve();
    expect(await loadPurchasing({ businessId: "x", venueId: "y" }, 28)).toEqual({ kind: "bad-link" });
    expect(await loadPurchasing({ businessId: BUSINESS, venueId: "" }, 28)).toEqual({ kind: "bad-link" });
    expect(await loadPurchasing({ businessId: "", venueId: "" }, 28)).toEqual({ kind: "bad-link" });
    serve({ errors: { stock_lots: { message: "down" } } });
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "unavailable" });
  });
});

describe("loadPurchasing with an answer it can't use", () => {
  it("passes on why figures are withheld, and offers another try only when it can help", async () => {
    answer(200, withheld("records_changed", "Moved."));
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "withheld", message: "Moved.", canRetry: true });
    answer(200, withheld("too_much_history", "Too much."));
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "withheld", message: "Too much.", canRetry: false });
  });

  it("refuses another venue, another period, an unknown shape, a page that is not JSON and a dropped connection", async () => {
    answer(200, figures([row(1)], { venueId: OTHER_VENUE }));
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "unavailable" });
    answer(200, figures([row(1)], { days: 7 }));
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "unavailable" });
    answer(200, { rows: [] });
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "unavailable" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 502 })));
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "unavailable" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    expect(await loadPurchasing(SCOPE, 28)).toEqual({ kind: "unavailable" });
  });

  it("waits as long as the screen does for a slow answer, and no longer", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    const slow = (ms: number) => vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => setTimeout(() => done(Response.json(figures([row(1)]))), ms))));
    slow(READ_LIMIT_MS - 1_000);
    const loaded = loadPurchasing(SCOPE, 28);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1_000);
    expect(await loaded).toMatchObject({ kind: "loaded" });
    slow(READ_LIMIT_MS + 1_000);
    const late = loadPurchasing(SCOPE, 28);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    expect(await late).toEqual({ kind: "unavailable" });
  });

  it("links to the screen for one venue", () => {
    expect(purchasingHref(SCOPE)).toBe(`/pilot/purchasing?businessId=${BUSINESS}&venueId=${VENUE}`);
  });
});

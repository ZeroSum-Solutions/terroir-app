// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { exportWorkspace, id, scope } from "@/domains/custody/inventory-export.fixtures.test-helper";
import { FINISHED_BOTTLES_MAX, STOCK_ROW_CAP, StockTooLargeError, stockTooLargeSchema, stockWorkspaceSchema, type StockWorkspace } from "@/domains/custody/stock-read";
import { fakeQuery, fakeScopeClient, fakeVenueGrant, type FakeResult } from "@/test/fixtures/pilot-scope-client";
import { GET } from "./route";

const mock = vi.hoisted(() => ({ create: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
vi.mock("@/adapters/pilot/physical-stock", () => ({ readPhysicalStock: mock.read }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function authority() {
  const grant = fakeVenueGrant({ actor_id: scope.actorId, tenant_id: scope.tenantId, venue_id: scope.venueId });
  const grants: FakeResult = { data: [grant], error: null };
  const business = { id: scope.tenantId, name: "Business" };
  const venue = { id: scope.venueId, business_id: scope.tenantId, name: "Venue" };
  const client = fakeScopeClient({ user: { id: id(90) }, grants,
    businesses: { data: [business], error: null }, venues: { data: [venue], error: null } });
  mock.create.mockResolvedValue(client);
  return { grant, grants, business, venue, client };
}

function heldRead(selected = true) {
  const auth = authority();
  const waiting = deferred<StockWorkspace>();
  const started = deferred<void>();
  mock.read.mockImplementation(() => { started.resolve(); return waiting.promise; });
  const query = selected ? `?businessId=${scope.tenantId}&venueId=${scope.venueId}` : "";
  const response = GET(new Request(`http://localhost/api/pilot/stock${query}`));
  const stock = exportWorkspace();
  // A valid identity marks the old payload, so denials must suppress it whole.
  stock.bottles[0].identity = { ...stock.bottles[0].identity, wineName: "SECRET_OLD_STOCK" };
  return { ...auth, waiting, started: started.promise, response, stock };
}

async function expectNeutral(response: Response, status: number, message: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Vary")).toBe("Cookie");
  const body = await response.text();
  expect(JSON.parse(body)).toEqual({ message });
  expect(body).not.toMatch(/bottles|lots|scope|actorUserId|SECRET_|private_cost|unit_cost|photo_url/);
  for (const value of [scope.actorId, scope.tenantId, scope.venueId, id(90)]) expect(body).not.toContain(value);
}

beforeEach(() => vi.resetAllMocks());

describe("GET stock final authority after the complete deferred read", () => {
  it("keeps stable authority and authenticates and reads grants twice on the same client", async () => {
    const state = heldRead();
    await state.started;
    expect(state.client.auth.getUser).toHaveBeenCalledTimes(1);
    expect(mock.read).toHaveBeenCalledWith(state.client, scope);
    state.waiting.resolve(state.stock);
    const response = await state.response;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(state.stock);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
    expect(mock.create).toHaveBeenCalledTimes(1);
    expect(state.client.auth.getUser).toHaveBeenCalledTimes(2);
    expect(state.client.from.mock.calls.filter(([table]) => table === "scope_grants")).toHaveLength(2);
    expect(state.client.rpc).not.toHaveBeenCalled();
  });

  it.each(["revocation", "catalog capability"])("denies %s lost while stock is in flight", async (change) => {
    const state = heldRead();
    await state.started;
    if (change === "revocation") Object.assign(state.grant, { revoked_at: "2026-10-15T12:00:00Z" });
    else state.grant.can_view_catalog = false;
    state.waiting.resolve(state.stock);
    await expectNeutral(await state.response, 403, "Pilot access is not assigned.");
    expect(state.client.auth.getUser).toHaveBeenCalledTimes(2);
    expect(state.client.rpc).not.toHaveBeenCalled();
  });

  it.each(["auth user", "ledger actor", "tenant", "venue"])("denies a changed %s without relabeling old stock", async (change) => {
    const state = heldRead(change !== "tenant" && change !== "venue");
    await state.started;
    if (change === "auth user") state.client.auth.getUser.mockResolvedValue({ data: { user: { id: id(91) } }, error: null });
    if (change === "ledger actor") state.grant.actor_id = id(92);
    if (change === "tenant") {
      state.grant.tenant_id = id(93);
      state.business.id = id(93);
      state.venue.business_id = id(93);
    }
    if (change === "venue") { state.grant.venue_id = id(94); state.venue.id = id(94); }
    state.waiting.resolve(state.stock);
    await expectNeutral(await state.response, 403, "Venue access changed. Request stock again.");
  });

  it("denies when the explicitly selected venue is no longer covered during the read", async () => {
    const state = heldRead();
    await state.started;
    state.grant.venue_id = id(94);
    state.venue.id = id(94);
    state.waiting.resolve(state.stock);
    await expectNeutral(await state.response, 403, "Pilot access is not assigned.");
  });

  it("propagates final sign-out without releasing stock", async () => {
    const state = heldRead();
    await state.started;
    state.client.auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    state.waiting.resolve(state.stock);
    await expectNeutral(await state.response, 401, "Sign in required.");
  });

  it("tells the screen which empty delivery was counted to zero and can be counted again", async () => {
    const state = heldRead();
    await state.started;
    const [first, ...others] = state.stock.lots;
    const stock = { ...state.stock, bottles: state.stock.bottles.filter(row => row.bottle.lotId !== first.lotId), lots: [{ ...first, packageCount: 0, materializedCount: 0 }, ...others] };
    const from = state.client.from.getMockImplementation()!;
    state.client.from.mockImplementation((table: string) => table === "stock_lots" ? fakeQuery({ data: [{ id: first.lotId, bottles: [{ id: id(1) }],
      disposition: { line: { receipt: { venue_id: scope.venueId, reversals: [] } } } }], error: null }) : from(table));
    state.waiting.resolve(stock);
    const response = await state.response;
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ ...stock, lots: [{ ...stock.lots[0], countedToZero: true }, ...others] });
  });

  it("returns a neutral 503 when the stock read fails", async () => {
    const state = heldRead();
    await state.started;
    state.waiting.reject(new Error("SECRET_READ_ERROR"));
    await expectNeutral(await state.response, 503, "Stock is temporarily unavailable.");
    expect(state.client.auth.getUser).toHaveBeenCalledTimes(1);
  });

  it("returns the same neutral 503 without leaking stock_read_inconsistent", async () => {
    const state = heldRead();
    await state.started;
    state.waiting.reject(new Error("stock_read_inconsistent"));
    const response = await state.response;
    expect(response.status).toBe(503);
    expect(await response.clone().text()).not.toContain("inconsistent");
    await expectNeutral(response, 503, "Stock is temporarily unavailable.");
  });

  it("returns a neutral 503 when final authentication throws", async () => {
    const state = heldRead();
    await state.started;
    state.client.auth.getUser.mockRejectedValue(new Error("SECRET_AUTH_ERROR"));
    state.waiting.resolve(state.stock);
    await expectNeutral(await state.response, 503, "Stock is temporarily unavailable.");
  });

  it("propagates a neutral final resolver failure without old stock", async () => {
    const state = heldRead();
    await state.started;
    state.grants.error = { code: "SYNTHETIC_UNAVAILABLE" };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    state.waiting.resolve(state.stock);
    try { await expectNeutral(await state.response, 503, "Pilot data is temporarily unavailable."); }
    finally { error.mockRestore(); }
  });
});

describe("GET stock past the cap, and finished bottles by id", () => {
  const url = (ids: string[] = []) => new Request(`http://localhost/api/pilot/stock?businessId=${scope.tenantId}&venueId=${scope.venueId}${ids.map((value) => `&bottleId=${value}`).join("")}`);

  it("answers live stock past the cap with its own code, whose stock it is, and where to look instead", async () => {
    authority();
    mock.read.mockRejectedValue(new StockTooLargeError());
    const response = await GET(url());
    expect(response.status).toBe(413);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = stockTooLargeSchema.parse(await response.json());
    expect(body).toMatchObject({ code: "stock_too_large", actorUserId: id(90), scope });
    expect(body.message).toContain("page by page");
  });

  it("says nothing about the venue when access was lost while reading past the cap", async () => {
    const { grant } = authority();
    mock.read.mockImplementation(async () => { grant.can_view_catalog = false; throw new StockTooLargeError(); });
    await expectNeutral(await GET(url()), 403, "Pilot access is not assigned.");
  });

  it("answers a venue exactly at the cap with a finished bottle on top", async () => {
    authority();
    const full = exportWorkspace(), row = full.bottles[0];
    full.bottles = Array.from({ length: STOCK_ROW_CAP + 1 }, (_, n) => ({ ...row, bottle: { ...row.bottle, bottleId: id(100_000 + n),
      ...(n === STOCK_ROW_CAP ? { status: "closed" as const, remainingMl: 0 } : {}) } }));
    mock.read.mockResolvedValue(full);
    const response = await GET(url([id(100_000 + STOCK_ROW_CAP)]));
    expect(response.status).toBe(200);
    expect((await response.json()).bottles).toHaveLength(STOCK_ROW_CAP + 1);
    // The room on top is for finished bottles only: one more live bottle is still refused.
    full.bottles[STOCK_ROW_CAP] = { ...row, bottle: { ...row.bottle, bottleId: id(100_000 + STOCK_ROW_CAP) } };
    expect(stockWorkspaceSchema.safeParse(full).success).toBe(false);
  });

  it("passes the finished bottles asked for to the reader, each once", async () => {
    const { client } = authority();
    mock.read.mockResolvedValue(exportWorkspace());
    expect((await GET(url([id(41), id(42), id(41)]))).status).toBe(200);
    expect(mock.read).toHaveBeenCalledWith(client, scope, undefined, [id(41), id(42)]);
  });

  it.each([["a value that is not an id", ["bad),or(1"]], ["too many ids", Array.from({ length: FINISHED_BOTTLES_MAX + 1 }, (_, n) => id(100 + n))]])("refuses %s before reading stock", async (_what, ids) => {
    authority();
    await expectNeutral(await GET(url(ids)), 400, "Choose a valid stock request.");
    expect(mock.read).not.toHaveBeenCalled();
  });
});

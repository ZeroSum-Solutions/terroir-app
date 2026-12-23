import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn(), rpc: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));

import { GET, POST } from "./handler";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = id(90), API = "http://localhost/api/pilot/stock/levels", VENUE = `?businessId=${id(1)}&venueId=${id(2)}`;
const stored = { version: 1, businessId: id(1), venueId: id(2), canEdit: false, levels: [] };
const body = { requestKey: id(9), businessId: id(1), venueId: id(2), packageId: id(3), expectedVersion: 0, minPackages: 6 };
const saved = { version: 1, kind: "stock_level", businessId: id(1), venueId: id(2), packageId: id(3), levelVersion: 1, minPackages: 6, outcome: "saved", replayed: false };
const get = (query: string) => GET(new Request(`${API}${query}`));
const post = (value: unknown, query = "") => POST(new Request(`${API}${query}`, { method: "POST", body: JSON.stringify(value), headers: { "content-type": "application/json" } }));
const refused = (code: string, message: string) => ({ data: null, error: { code, message } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
  mocks.create.mockResolvedValue({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } });
});

describe("reading stock levels", () => {
  it("answers for the signed-in account and is not cached", async () => {
    mocks.rpc.mockResolvedValue({ data: stored, error: null });
    const response = await get(`${VENUE}&packageId=${id(3)}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ...stored, accountId: USER });
    expect(mocks.rpc).toHaveBeenCalledWith("pilot_read_stock_levels", { p_business_id: id(1), p_venue_id: id(2), p_package_id: id(3) });
  });
  it.each(["", `?businessId=${id(1)}`, `${VENUE}&packageId=x`, `${VENUE}&packageId=`, `${VENUE}&venueId=${id(3)}`, `${VENUE}&actor=1`])("refuses the address %j", async (query) => {
    expect((await get(query)).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("tells another business only that it can't see them", async () => {
    mocks.rpc.mockResolvedValue(refused("42501", "STOCK_LEVEL_DENIED"));
    const response = await get(VENUE);
    expect(response.status).toBe(403);
    expect((await response.json()).message).toBe("You can't see this venue's stock levels. Ask the restaurant's owner for access.");
  });
  it("refuses a signed-out request before the database", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status: 401 } });
    expect((await get(VENUE)).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("saving a stock level", () => {
  it("saves what was pressed", async () => {
    mocks.rpc.mockResolvedValue({ data: saved, error: null });
    const response = await post(body);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(saved);
    expect(mocks.rpc.mock.calls).toEqual([["pilot_save_stock_level", { p_request_key: id(9), p_business_id: id(1), p_venue_id: id(2), p_package_id: id(3), p_expected_version: 0, p_min_packages: 6 }]]);
  });
  it("sends a clear as null", async () => {
    mocks.rpc.mockResolvedValue({ data: { ...saved, minPackages: null, levelVersion: 3 }, error: null });
    expect((await post({ ...body, expectedVersion: 2, minPackages: null })).status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_expected_version: 2, p_min_packages: null });
  });
  it("sends ids in lower case however they were typed", async () => {
    const letters = "abcdef00-0000-4000-8000-000000000003";
    mocks.rpc.mockResolvedValue({ data: { ...saved, packageId: letters }, error: null });
    expect((await post({ ...body, packageId: letters.toUpperCase() })).status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_package_id: letters });
    mocks.rpc.mockResolvedValue({ data: stored, error: null });
    await get(`${VENUE}&packageId=${letters.toUpperCase()}`);
    expect(mocks.rpc).toHaveBeenLastCalledWith("pilot_read_stock_levels", expect.objectContaining({ p_package_id: letters }));
  });
  it("saves nothing for a signed-out request", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status: 401 } });
    expect((await post(body)).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("gives no answer to a session that changed while it was working", async () => {
    mocks.rpc.mockImplementation(async () => {
      mocks.getUser.mockResolvedValue({ data: { user: { id: id(91) } }, error: null });
      return { data: saved, error: null };
    });
    const response = await post(body);
    expect(response.status).toBe(401);
    expect(await response.json()).not.toHaveProperty("levelVersion");
  });
  it("answers 503 when the database's answer is about something else, or it stays busy", async () => {
    mocks.rpc.mockResolvedValue({ data: { ...saved, venueId: id(5) }, error: null });
    expect((await post(body)).status).toBe(503);
    mocks.rpc.mockResolvedValue(refused("40001", "SCOPE_GRANTS_RETRY_TRANSACTION"));
    const busy = await post(body);
    expect([busy.status, busy.headers.get("cache-control")]).toEqual([503, "no-store"]);
  });
  it("refuses a wrong or missing number before the database", async () => {
    const { minPackages: _left, ...without } = body;
    for (const wrong of [{ ...body, minPackages: 0 }, { ...body, minPackages: 10_000 }, without, { ...body, actorId: id(4) }]) expect((await post(wrong)).status).toBe(400);
    expect((await post(body, VENUE)).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([
    ["PT409", "STOCK_LEVEL_STALE", 409], ["55000", "STOCK_LEVEL_NOT_LISTED", 409], ["42501", "STOCK_LEVEL_DENIED", 403], ["42501", "SETUP_DENIED", 403], ["42501", "SETUP_ACTOR_DISABLED", 403], ["42501", "SETUP_AUTH_REQUIRED", 401], ["23505", "SETUP_KEY_CONFLICT", 409], ["22023", "SETUP_REQUEST_INVALID", 400],
  ])("answers %s %s with %i and plain words", async (code, message, status) => {
    mocks.rpc.mockResolvedValue(refused(code, message));
    const response = await post(body);
    expect(response.status).toBe(status);
    const answer = await response.json();
    expect(answer.code).toBe(message);
    expect(answer.message).not.toContain("_");
  });
});

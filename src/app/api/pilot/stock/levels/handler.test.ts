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
    expect(await response.json()).toEqual(saved);
  });
  it("refuses a wrong or missing number before the database", async () => {
    const { minPackages: _left, ...without } = body;
    for (const wrong of [{ ...body, minPackages: 0 }, { ...body, minPackages: 10_000 }, without, { ...body, actorId: id(4) }]) expect((await post(wrong)).status).toBe(400);
    expect((await post(body, VENUE)).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([
    ["PT409", "STOCK_LEVEL_STALE", 409], ["55000", "STOCK_LEVEL_NOT_LISTED", 409], ["42501", "STOCK_LEVEL_DENIED", 403], ["42501", "SETUP_NOT_OWNER", 403], ["22023", "SETUP_REQUEST_INVALID", 400],
  ])("answers %s %s with %i and plain words", async (code, message, status) => {
    mocks.rpc.mockResolvedValue(refused(code, message));
    const response = await post(body);
    expect(response.status).toBe(status);
    const answer = await response.json();
    expect(answer.code).toBe(message);
    expect(answer.message).not.toContain("_");
  });
});

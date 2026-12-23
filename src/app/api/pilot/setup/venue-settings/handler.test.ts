import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn(), rpc: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));

import { GET, POST } from "./handler";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = id(90), API = "http://localhost/api/pilot/setup/venue-settings";
const stored = { version: 1, businessId: id(1), venueId: id(2), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: false, recordedCurrencies: null };
const body = { requestKey: id(9), businessId: id(1), venueId: id(2), expectedVersion: 0, settings: { timeZone: "Europe/Paris", dayStartHour: 5, currency: "EUR" } };
/** What the page sends: the save, and the account whose page it is. */
const sent = { accountId: USER, ...body };
const saved = { version: 1, kind: "venue_settings", businessId: id(1), venueId: id(2), settingsVersion: 1, ...body.settings, outcome: "saved", replayed: false };
const get = (query: string) => GET(new Request(`${API}${query}`));
const post = (value: unknown, query = "") => POST(new Request(`${API}${query}`, { method: "POST", body: JSON.stringify(value), headers: { "content-type": "application/json" } }));
const refused = (code: string, message: string) => ({ data: null, error: { code, message } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
  mocks.create.mockResolvedValue({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } });
});

describe("reading venue settings", () => {
  it("answers what is stored, with nulls for what nobody chose, and is not cached", async () => {
    mocks.rpc.mockResolvedValue({ data: stored, error: null });
    const response = await get(`?businessId=${id(1)}&venueId=${id(2)}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ...stored, accountId: USER });
    expect(mocks.rpc.mock.calls).toEqual([["pilot_read_venue_settings", { p_business_id: id(1), p_venue_id: id(2) }]]);
  });
  it.each(["", `?businessId=${id(1)}`, `?businessId=${id(1)}&venueId=x`, `?businessId=${id(1)}&venueId=${id(2)}&venueId=${id(3)}`, `?businessId=${id(1)}&venueId=${id(2)}&actor=1`])("refuses the address %j", async (query) => {
    expect((await get(query)).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("tells another business only that it can't see them", async () => {
    mocks.rpc.mockResolvedValue(refused("42501", "VENUE_SETTINGS_DENIED"));
    const response = await get(`?businessId=${id(1)}&venueId=${id(2)}`);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "VENUE_SETTINGS_DENIED", message: "You can't see this venue's settings. Ask the restaurant's owner for access." });
  });
  it("refuses a signed-out request before the database", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status: 401 } });
    expect((await get(`?businessId=${id(1)}&venueId=${id(2)}`)).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("saving venue settings", () => {
  it("saves what was confirmed", async () => {
    mocks.rpc.mockResolvedValue({ data: saved, error: null });
    const response = await post(sent);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(saved);
    expect(mocks.rpc.mock.calls).toEqual([["pilot_setup_save_venue_settings", { p_request_key: id(9), p_business_id: id(1), p_venue_id: id(2), p_expected_version: 0, p_settings: body.settings }]]);
  });
  it("saves nothing for a page that shows another account, though both own the venue", async () => {
    mocks.rpc.mockResolvedValue({ data: saved, error: null });
    const response = await post({ ...sent, accountId: id(91) });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: "ACCOUNT_CHANGED", message: "Someone else is signed in on this device now, so nothing was saved." });
    expect((await post(body)).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("lets the database decide whether a zone exists, so a stored one never blocks another change", async () => {
    mocks.rpc.mockResolvedValue(refused("22023", "SETUP_REQUEST_INVALID"));
    expect((await post({ ...sent, settings: { ...body.settings, timeZone: "Mars/Olympus" } })).status).toBe(400);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it("refuses what cannot be a zone, and a stray address, before the database", async () => {
    expect((await post({ ...sent, settings: { ...body.settings, timeZone: "UTC" } })).status).toBe(400);
    expect((await post(sent, "?venueId=x")).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([
    ["PT409", "VENUE_SETTINGS_STALE", 409], ["55000", "VENUE_CURRENCY_IN_USE", 409], ["42501", "SETUP_NOT_OWNER", 403], ["22023", "SETUP_REQUEST_INVALID", 400],
  ])("answers %s %s with %i and plain words", async (code, message, status) => {
    mocks.rpc.mockResolvedValue(refused(code, message));
    const response = await post(sent);
    expect(response.status).toBe(status);
    const answer = await response.json();
    expect(answer.code).toBe(message);
    expect(answer.message).not.toContain("_");
  });
  it("does not answer a session that changed meanwhile", async () => {
    mocks.rpc.mockResolvedValue(refused("PT409", "VENUE_SETTINGS_STALE"));
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: USER } }, error: null }).mockResolvedValueOnce({ data: { user: { id: id(91) } }, error: null });
    expect((await post(sent)).status).toBe(401);
  });
  it("does not say saved when the session changed after a save, and gives the same answer to the same request later", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: saved, error: null }).mockResolvedValueOnce({ data: { ...saved, replayed: true }, error: null });
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: USER } }, error: null }).mockResolvedValueOnce({ data: { user: { id: id(91) } }, error: null });
    const lost = await post(sent);
    expect(lost.status).toBe(401);
    expect(JSON.stringify(await lost.json())).not.toContain("saved");
    expect(await (await post(sent)).json()).toEqual({ ...saved, replayed: true });
    expect(mocks.rpc.mock.calls[1]).toEqual(mocks.rpc.mock.calls[0]);
  });
});

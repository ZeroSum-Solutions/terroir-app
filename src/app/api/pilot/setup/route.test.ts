import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn(), rpc: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));

import { GET, POST } from "./route";
import { POST as VENUES } from "./venues/route";
import { POST as WINES } from "./wines/route";
import { POST as CELLAR } from "./cellar-import/route";
import { GET as TEAM, POST as SET_ACCESS } from "../team/route";
import { POST as REVOKE } from "../team/revoke/route";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = id(90);
const post = (path: string, body: unknown) => new Request(`http://localhost${path}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } });
const created = { version: 1, kind: "create_restaurant", businessId: id(1), businessName: "North", venueId: id(2), venueName: "Bar", places: [{ placeId: id(3), name: "Cellar" }], replayed: false };
const refusal = (code: string, message: string) => ({ data: null, error: { code, message } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
  mocks.create.mockResolvedValue({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } });
});

describe("setup status", () => {
  it("returns the validated status for the verified account, with no-store", async () => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, actor: "none", owned: [], otherAccess: false }, error: null });
    const response = await GET(new Request("http://localhost/api/pilot/setup"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ version: 1, actor: "none", owned: [], otherAccess: false, accountId: USER });
    expect(mocks.rpc).toHaveBeenCalledWith("pilot_setup_status", {});
  });

  it("refuses a signed-out request before the database", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status: 401 } });
    const response = await GET(new Request("http://localhost/api/pilot/setup"));
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses a query string", async () => {
    expect((await GET(new Request("http://localhost/api/pilot/setup?businessId=x"))).status).toBe(400);
  });

  it("fails closed on an answer that does not match the contract", async () => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, actor: "active", owned: [{ businessId: "nope" }], otherAccess: false }, error: null });
    expect((await GET(new Request("http://localhost/api/pilot/setup"))).status).toBe(503);
  });
});

describe("create a restaurant", () => {
  const body = { requestKey: id(9), businessName: "  North  ", venueName: "Bar", places: ["Cellar"] };

  it("sends trimmed names and only the request; never an account", async () => {
    mocks.rpc.mockResolvedValue({ data: created, error: null });
    const response = await POST(post("/api/pilot/setup", body));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("pilot_setup_create_restaurant", { p_request_key: id(9), p_business_name: "North", p_venue_name: "Bar", p_places: ["Cellar"] });
    expect(mocks.getUser).toHaveBeenCalledTimes(2);
  });

  it("does not return the answer to a session that changed during the request", async () => {
    mocks.rpc.mockResolvedValue({ data: created, error: null });
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: USER } }, error: null }).mockResolvedValueOnce({ data: { user: { id: id(91) } }, error: null });
    const response = await POST(post("/api/pilot/setup", body));
    expect(response.status).toBe(401);
    expect(JSON.stringify(await response.json())).not.toContain(id(1));
  });

  it.each<[unknown, string]>([
    [{ ...body, accountId: id(5) }, "an extra field"],
    [{ ...body, places: ["Cellar", "cellar"] }, "repeated places"],
    [{ ...body, places: Array.from({ length: 21 }, (_, n) => `Room ${n}`) }, "more than 20 places"],
    [{ ...body, requestKey: "1" }, "a malformed key"],
    [{ ...body, venueName: "" }, "an empty name"],
    ["{", "broken JSON"],
  ])("refuses %s before the database (%s)", async (value) => {
    const response = await POST(post("/api/pilot/setup", value));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["42501", "SETUP_ACTOR_DISABLED", 403],
    ["23505", "SETUP_ALREADY_OWNS", 409],
    ["23505", "SETUP_KEY_CONFLICT", 409],
    ["42501", "SETUP_AUTH_REQUIRED", 401],
  ])("maps %s %s to %i with a plain message", async (code, message, status) => {
    mocks.rpc.mockResolvedValue(refusal(code, message));
    const response = await POST(post("/api/pilot/setup", body));
    expect(response.status).toBe(status);
    const json = await response.json();
    expect(json.code).toBe(message);
    expect(json.message).not.toMatch(/SETUP_|scope|tenant|actor|grant/i);
  });

  it("resends the same request when the grant gate is busy, then succeeds", async () => {
    mocks.rpc.mockResolvedValueOnce(refusal("40001", "SCOPE_GRANTS_RETRY_TRANSACTION")).mockResolvedValueOnce({ data: created, error: null });
    const response = await POST(post("/api/pilot/setup", body));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);
  });

  it("answers a retryable 503 when the gate stays busy", async () => {
    mocks.rpc.mockResolvedValue(refusal("40001", "SCOPE_GRANTS_RETRY_TRANSACTION"));
    const response = await POST(post("/api/pilot/setup", body));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect((await response.json()).code).toBe("SETUP_BUSY");
    expect(mocks.rpc).toHaveBeenCalledTimes(4);
  });

  it("treats a refused isolation level as a server fault, not a retry or a sign-in", async () => {
    mocks.rpc.mockResolvedValue(refusal("25001", "SETUP_READ_COMMITTED_REQUIRED"));
    const response = await POST(post("/api/pilot/setup", body));
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("SETUP_UNAVAILABLE");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("treats an unknown database error as unconfirmed", async () => {
    mocks.rpc.mockResolvedValue(refusal("XX000", "boom"));
    const response = await POST(post("/api/pilot/setup", body));
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("SETUP_UNAVAILABLE");
  });
});

describe("venues and wines", () => {
  it("adds a venue with its key", async () => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, kind: "add_venue", businessId: id(1), venueId: id(4), venueName: "Terrace", places: [], replayed: false }, error: null });
    const response = await VENUES(post("/api/pilot/setup/venues", { action: "add", requestKey: id(9), businessId: id(1), venueName: "Terrace", places: [] }));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("pilot_setup_add_venue", { p_request_key: id(9), p_business_id: id(1), p_venue_name: "Terrace", p_places: [] });
  });

  it("renames a venue", async () => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, kind: "update_venue", businessId: id(1), venueId: id(2), venueName: "Garden", places: [] }, error: null });
    const response = await VENUES(post("/api/pilot/setup/venues", { action: "update", businessId: id(1), venueId: id(2), venueName: "Garden", places: [] }));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("pilot_setup_update_venue", { p_business_id: id(1), p_venue_id: id(2), p_venue_name: "Garden", p_places: [] });
  });

  it("refuses a 21st venue with a plain limit", async () => {
    mocks.rpc.mockResolvedValue(refusal("54000", "SETUP_VENUE_LIMIT"));
    const response = await VENUES(post("/api/pilot/setup/venues", { action: "add", requestKey: id(9), businessId: id(1), venueName: "Annex", places: [] }));
    expect(response.status).toBe(409);
    expect((await response.json()).message).toBe("A restaurant can have up to 20 venues here.");
  });

  it("refuses a non-owner with the owner message", async () => {
    mocks.rpc.mockResolvedValue(refusal("42501", "SETUP_NOT_OWNER"));
    const response = await VENUES(post("/api/pilot/setup/venues", { action: "update", businessId: id(1), venueId: id(2), venueName: "Garden", places: [] }));
    expect(response.status).toBe(403);
    expect((await response.json()).message).toBe("Only the restaurant's owner can do this.");
  });

  const wine = { producer: "Clos Test", wine: "Rouge", vintageKind: "year", vintageYear: 2019, volumeMl: 750 };
  it("adds wines and returns what was added", async () => {
    const result = { version: 1, kind: "add_wines", businessId: id(1), venueId: id(2), added: 1, alreadyListed: 0, listedAgain: 0, replayed: false,
      wines: [{ line: 1, producer: "Clos Test", wine: "Rouge", vintageKind: "year", vintageYear: 2019, volumeMl: 750, packageId: id(5), approvalId: id(6), outcome: "added" }] };
    mocks.rpc.mockResolvedValue({ data: result, error: null });
    const response = await WINES(post("/api/pilot/setup/wines", { requestKey: id(9), businessId: id(1), venueId: id(2), wines: [wine] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
  });

  it.each<[Record<string, unknown>, string]>([
    [{ ...wine, vintageYear: undefined }, "a year without its vintage"],
    [{ ...wine, vintageKind: "non_vintage" }, "a vintage on a non-vintage wine"],
    [{ ...wine, volumeMl: 10 }, "a bottle under 50 ml"],
    [{ ...wine, cost: 12 }, "a cost field"],
  ])("refuses %s (%s)", async (line) => {
    const response = await WINES(post("/api/pilot/setup/wines", { requestKey: id(9), businessId: id(1), venueId: id(2), wines: [line] }));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses more than 200 wines and an empty list", async () => {
    for (const wines of [[], Array.from({ length: 201 }, () => wine)]) {
      expect((await WINES(post("/api/pilot/setup/wines", { requestKey: id(9), businessId: id(1), venueId: id(2), wines }))).status).toBe(400);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("team", () => {
  it("lists the team for one business only", async () => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, businessId: id(1), venues: [], members: [] }, error: null });
    expect((await TEAM(new Request(`http://localhost/api/pilot/team?businessId=${id(1)}`))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("pilot_team_list", { p_business_id: id(1) });
    for (const query of ["", "?businessId=x", `?businessId=${id(1)}&businessId=${id(2)}`, `?businessId=${id(1)}&venueId=${id(2)}`]) {
      expect((await TEAM(new Request(`http://localhost/api/pilot/team${query}`))).status).toBe(400);
    }
  });

  it("gives access with the chosen role and venue", async () => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, kind: "team_set_access", businessId: id(1), venueId: id(2), role: "server", grantId: id(7), outcome: "granted" }, error: null });
    const response = await SET_ACCESS(post("/api/pilot/team", { businessId: id(1), venueId: id(2), email: " ana@example.test ", role: "server" }));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("pilot_team_set_access", { p_business_id: id(1), p_venue_id: id(2), p_email: "ana@example.test", p_role: "server" });
  });

  it("refuses an owner with a venue and a venue role without one", async () => {
    expect((await SET_ACCESS(post("/api/pilot/team", { businessId: id(1), venueId: id(2), email: "a@example.test", role: "owner" }))).status).toBe(400);
    expect((await SET_ACCESS(post("/api/pilot/team", { businessId: id(1), venueId: null, email: "a@example.test", role: "server" }))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("answers one neutral message for an email it cannot use", async () => {
    mocks.rpc.mockResolvedValue(refusal("22023", "TEAM_ACCOUNT_UNAVAILABLE"));
    const response = await SET_ACCESS(post("/api/pilot/team", { businessId: id(1), venueId: id(2), email: "nobody@example.test", role: "server" }));
    expect(response.status).toBe(422);
    const json = await response.json();
    expect(json.message).not.toMatch(/exist|found|disabled|deleted/i);
  });

  it.each([
    ["22023", "TEAM_ACCOUNT_UNAVAILABLE"], ["22023", "TEAM_SELF"], ["42501", "SETUP_NOT_OWNER"], ["55000", "TEAM_LAST_OWNER"], ["XX000", "boom"],
  ])("never echoes the submitted email (%s %s)", async (code, message) => {
    mocks.rpc.mockResolvedValue(refusal(code, message));
    const response = await SET_ACCESS(post("/api/pilot/team", { businessId: id(1), venueId: id(2), email: "Private.Person@example.test", role: "server" }));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.text()).toLowerCase()).not.toContain("private.person");
  });

  it("does not echo an invalid email either", async () => {
    const response = await SET_ACCESS(post("/api/pilot/team", { businessId: id(1), venueId: id(2), email: "Private.Person", role: "server" }));
    expect(response.status).toBe(400);
    expect((await response.text()).toLowerCase()).not.toContain("private.person");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses removing the last owner", async () => {
    mocks.rpc.mockResolvedValue(refusal("55000", "TEAM_LAST_OWNER"));
    const response = await REVOKE(post("/api/pilot/team/revoke", { businessId: id(1), grantId: id(7) }));
    expect(response.status).toBe(409);
    expect((await response.json()).message).toBe("A restaurant needs at least one owner. Add another owner first.");
  });
});

describe("request bodies", () => {
  it("answers an oversized body with 413, a code, no-store and Vary: Cookie, before the database", async () => {
    const wines = Array.from({ length: 200 }, () => ({ producer: "P".repeat(700), wine: "W", vintageKind: "unknown", volumeMl: 750 }));
    const response = await WINES(post("/api/pilot/setup/wines", { requestKey: id(9), businessId: id(1), venueId: id(2), wines }));
    expect(response.status).toBe(413);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
    const json = await response.json();
    expect(json.code).toBe("SETUP_REQUEST_TOO_LARGE");
    expect(json.message).not.toMatch(/operation|retained/i);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("answers broken JSON with a code and the setup headers", async () => {
    const response = await SET_ACCESS(post("/api/pilot/team", "{\"email\":\"private.person@example.test\""));
    expect(response.status).toBe(400);
    expect(response.headers.get("vary")).toBe("Cookie");
    const text = await response.text();
    expect(JSON.parse(text).code).toBe("SETUP_REQUEST_INVALID");
    expect(text).not.toContain("private.person");
  });
});

describe("bring in a cellar", () => {
  const line = { row: 2, producer: "Domaine Exemple", wine: "Village Rouge", vintageKind: "year", vintageYear: 2015, volumeMl: 750, bottles: 6, costMinor: "4250" };
  const body = { businessId: id(1), venueId: id(2), fileSha256: "a".repeat(64), fileName: "Cellar list.xlsx", currency: "USD", lines: [line] };
  const saved = { version: 1, kind: "import_cellar", businessId: id(1), venueId: id(2), lines: 1, deliveries: 1, bottles: 6, savedBefore: 0 };
  const send = (value: unknown) => CELLAR(post("/api/pilot/setup/cellar-import", value));

  it("sends the file's fingerprint and the rows, and answers what was saved", async () => {
    mocks.rpc.mockResolvedValue({ data: saved, error: null });
    const response = await send(body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(saved);
    expect(mocks.rpc).toHaveBeenCalledWith("pilot_import_cellar", { p_business_id: id(1), p_venue_id: id(2), p_source: { sha256: body.fileSha256, name: body.fileName, currency: "USD" }, p_lines: [line] });
  });
  it.each([
    ["no rows", { ...body, lines: [] }], ["a cost with a fraction", { ...body, lines: [{ ...line, costMinor: "42.5" }] }],
    ["a field it doesn't know", { ...body, lines: [{ ...line, notes: [] }] }], ["201 rows", { ...body, lines: Array.from({ length: 201 }, (_, index) => ({ ...line, row: index + 1 })) }],
  ])("refuses %s before the database", async (_what, value) => {
    expect((await send(value)).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([["STOCK_OPERATION_CONFLICT", "23505", 409], ["STOCK_PERMISSION_DENIED", "42501", 403], ["SETUP_NOT_OWNER", "42501", 403]])("passes on %s", async (message, code, status) => {
    mocks.rpc.mockResolvedValue(refusal(code, message));
    const response = await send(body);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code: message });
  });
});

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ReconciliationReadError, type LiveReconciliationView } from "@/adapters/pilot/reconciliation";
import { REQUEST_STORE } from "@/lib/observability/note-failure";
import {
  FAKE_ACTOR,
  FAKE_BUSINESS_A,
  FAKE_USER,
  FAKE_VENUE_A1,
  fakeScopeClient,
  fakeVenueGrant,
  type FakeResult,
} from "@/test/fixtures/pilot-scope-client";
import { GET } from "./route";

const mock = vi.hoisted(() => ({ create: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mock.create }));
vi.mock("@/adapters/pilot/reconciliation", async (orig) => ({
  ...(await orig<object>()),
  readLiveReconciliationWindow: mock.read,
}));

const PKG_ID = "00000000-0000-4000-8000-000000000100";
const OPEN_AT = "2026-12-20T16:00:00.000000Z";
const CLOSE_AT = "2026-12-20T23:30:00.000000Z";

function sampleView(overrides: Partial<LiveReconciliationView> = {}): LiveReconciliationView {
  return {
    status: "available",
    isSyntheticDemo: false,
    posIncluded: true,
    windowSource: "count_sessions",
    scope: { tenantId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1, actorId: FAKE_ACTOR },
    openingAt: OPEN_AT,
    cutoff: CLOSE_AT,
    inputSha256: "a".repeat(64),
    packages: [],
    unmappedCount: 0,
    exceptions: [],
    result: null,
    ...overrides,
  };
}

function setupAuth(grantOverrides: Record<string, unknown> = {}, user: { id: string } | null = { id: FAKE_USER }) {
  const grant = fakeVenueGrant({ can_reconcile_pos: true, ...grantOverrides });
  const grants: FakeResult = { data: [grant], error: null };
  const client = fakeScopeClient({ user, grants });
  mock.create.mockResolvedValue(client);
  return { client, grant, grants };
}

function makeReq(query = `businessId=${FAKE_BUSINESS_A}&venueId=${FAKE_VENUE_A1}`) {
  return new Request(`http://localhost/api/pilot/reconciliation${query ? `?${query}` : ""}`);
}

beforeEach(() => vi.resetAllMocks());

describe("GET /api/pilot/reconciliation", () => {
  it("returns 200 no-store JSON, passes validated params, and re-checks scope authority", async () => {
    const { client } = setupAuth({ can_reconcile_pos: true });
    mock.read.mockResolvedValue(sampleView());

    const res = await GET(makeReq(
      `businessId=${FAKE_BUSINESS_A}&venueId=${FAKE_VENUE_A1}&packageId=${PKG_ID}&openingAt=${encodeURIComponent(OPEN_AT)}&cutoff=${encodeURIComponent(CLOSE_AT)}`,
    ));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Vary")).toBe("Cookie");
    expect(mock.read).toHaveBeenCalledWith(
      client,
      { actorId: FAKE_ACTOR, tenantId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 },
      { packageId: PKG_ID, openingAt: OPEN_AT, cutoff: CLOSE_AT, includePos: true },
    );
    expect(client.auth.getUser).toHaveBeenCalledTimes(2);
    expect(await res.json()).toMatchObject({
      status: "available",
      actorUserId: FAKE_USER,
      context: { businessName: "Business A", venueName: "Venue A1" },
    });
  });

  it("passes includePos: false when actor lacks can_reconcile_pos", async () => {
    const { client } = setupAuth({ can_reconcile_pos: false });
    mock.read.mockResolvedValue(sampleView({ status: "unavailable", posIncluded: false, unavailableReason: "POS omitted" }));

    const res = await GET(makeReq());
    expect(res.status).toBe(200);
    expect(mock.read).toHaveBeenCalledWith(
      client,
      { actorId: FAKE_ACTOR, tenantId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 },
      { packageId: undefined, openingAt: undefined, cutoff: undefined, includePos: false },
    );
  });

  it("returns 401 when signed out without reading reconciliation", async () => {
    setupAuth({}, null);
    const res = await GET(makeReq());
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("returns 403 when pilot access is denied or revoked mid-flight", async () => {
    const denied = fakeScopeClient({ grants: { data: [], error: null } });
    mock.create.mockResolvedValueOnce(denied);
    expect((await GET(makeReq())).status).toBe(403);
    expect(mock.read).not.toHaveBeenCalled();

    const { grant } = setupAuth({ can_reconcile_pos: true });
    mock.read.mockImplementationOnce(async () => {
      Object.assign(grant, { revoked_at: "2026-12-20T23:31:00Z" });
      return sampleView({ unavailableReason: "SECRET_IN_FLIGHT" });
    });
    const revokedRes = await GET(makeReq());
    expect(revokedRes.status).toBe(403);
    expect(revokedRes.headers.get("Cache-Control")).toBe("no-store");
    expect(await revokedRes.text()).not.toContain("SECRET_IN_FLIGHT");
  });

  it("fails closed with 403 if can_reconcile_pos is revoked mid-read while venue access remains active", async () => {
    const { grant } = setupAuth({ can_reconcile_pos: true });
    mock.read.mockImplementationOnce(async () => {
      Object.assign(grant, { can_reconcile_pos: false });
      return sampleView({ posIncluded: true, unavailableReason: "SECRET_POS_EVIDENCE" });
    });
    const res = await GET(makeReq());
    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).not.toContain("SECRET_POS_EVIDENCE");

    // Also verify revocation when a second non-POS venue grant keeps general venue scope alive.
    const posGrant = fakeVenueGrant({ can_reconcile_pos: true });
    const baseGrant = fakeVenueGrant({ can_reconcile_pos: false });
    const client = fakeScopeClient({ grants: { data: [baseGrant, posGrant], error: null } });
    mock.create.mockResolvedValueOnce(client);
    mock.read.mockImplementationOnce(async () => {
      Object.assign(posGrant, { revoked_at: "2026-12-20T23:31:00Z" });
      return sampleView({ posIncluded: true, unavailableReason: "SECRET_POS_ROW" });
    });
    const multiRes = await GET(makeReq());
    expect(multiRes.status).toBe(403);
    expect(multiRes.headers.get("Cache-Control")).toBe("no-store");
    expect(await multiRes.text()).not.toContain("SECRET_POS_ROW");
  });

  it("returns 400 on invalid query params or reversed window bounds", async () => {
    setupAuth({ can_reconcile_pos: true });
    const badQueries = [
      `businessId=not-a-uuid&venueId=${FAKE_VENUE_A1}`,
      `businessId=${FAKE_BUSINESS_A}&venueId=${FAKE_VENUE_A1}&packageId=bad-id`,
      `businessId=${FAKE_BUSINESS_A}&venueId=${FAKE_VENUE_A1}&openingAt=not-a-date`,
      `businessId=${FAKE_BUSINESS_A}&venueId=${FAKE_VENUE_A1}&openingAt=${encodeURIComponent(CLOSE_AT)}&cutoff=${encodeURIComponent(OPEN_AT)}`,
      `tenantId=${FAKE_BUSINESS_A}&venueId=${FAKE_VENUE_A1}`,
    ];
    for (const q of badQueries) {
      const res = await GET(makeReq(q));
      expect(res.status).toBe(400);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    }
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("passes one past closing count id and refuses it repeated, malformed or mixed with a window", async () => {
    setupAuth({ can_reconcile_pos: true });
    mock.read.mockResolvedValue(sampleView());
    const scope = `businessId=${FAKE_BUSINESS_A}&venueId=${FAKE_VENUE_A1}`;
    const session = "00000000-0000-4000-8000-0000000000AB";
    expect((await GET(makeReq(`${scope}&closingSessionId=${session}`))).status).toBe(200);
    expect(mock.read.mock.calls[0][2]).toMatchObject({ closingSessionId: session.toLowerCase(), includePos: true });
    mock.read.mockClear();
    for (const bad of [
      "closingSessionId=tonight", "closingSessionId=", `closingSessionId=${session}&closingSessionId=${session}`,
      `closingSessionId=${session}&cutoff=${encodeURIComponent(CLOSE_AT)}`, `closingSessionId=${session}&openingAt=${encodeURIComponent(OPEN_AT)}`,
    ]) expect((await GET(makeReq(`${scope}&${bad}`))).status).toBe(400);
    expect(mock.read).not.toHaveBeenCalled();
  });

  it("answers 404 in plain words for a closing count of another venue", async () => {
    setupAuth({ can_reconcile_pos: true });
    mock.read.mockRejectedValueOnce(new ReconciliationReadError("reconciliation_session_unknown"));
    const res = await GET(makeReq());
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ message: "That closing count was not found for this venue." });
  });

  it.each([
    ["reconciliation_limit_exceeded", "There are more sales or stock records here than one comparison can read, so nothing was compared. Trying again will not help."],
    ["reconciliation_records_changed", "Records were being saved while this was read. Try again in a moment."],
  ] as const)("says in plain words what %s means, and still notes it", async (code, message) => {
    setupAuth({ can_reconcile_pos: true });
    const observed = { noted: null as { error: unknown } | null, upstream: null };
    vi.stubGlobal(REQUEST_STORE as unknown as string, { getStore: () => observed });
    mock.read.mockRejectedValueOnce(new ReconciliationReadError(code));
    const res = await GET(makeReq());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ message });
    expect(observed.noted?.error).toMatchObject({ code });
    vi.unstubAllGlobals();
  });

  it("returns neutral 503 on ReconciliationReadError without leaking internal details", async () => {
    setupAuth({ can_reconcile_pos: true });
    mock.read.mockRejectedValueOnce(new ReconciliationReadError("reconciliation_read_unavailable", "SECRET_SQL_ERR"));
    const res = await GET(makeReq());
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ message: "Reconciliation is temporarily unavailable." });
    expect(text).not.toContain("SECRET_SQL_ERR");
  });
});

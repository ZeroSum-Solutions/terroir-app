import { beforeEach, describe, expect, it, vi } from "vitest";

import { FAKE_USER, FAKE_BUSINESS_A, FAKE_BUSINESS_B, FAKE_TWO_CONTEXTS, FAKE_VENUE_A1, FAKE_VENUE_B1, fakeScopeClient, fakeVenueGrant } from "@/test/fixtures/pilot-scope-client";

const createClientMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }));
const listApproved = vi.hoisted(() => vi.fn());
vi.mock("@/adapters/pilot/receiving-catalog", () => ({ createApprovedCatalogAdapter: () => ({ listApproved }) }));

import { MATCH_BODY_LIMIT, matchDelivery } from "./match-http";

const uuid = (group: string, n: number) => `${group}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, text = "Example Estate River Red 2019 750 ml bottle") => ({ id: uuid("6", n), text, verbatim: true });
function post(body: unknown, params = ""): Request {
  return new Request(`http://localhost/api/pilot/receiving/match${params}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
}
function approved(n: number, overrides: Record<string, unknown> = {}) {
  return { approvalId: uuid("3", n), businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1, packageId: uuid("4", n), packageKind: "bottle", volumeMl: 750, releaseId: uuid("7", n),
    vintageKind: "year", vintageYear: 2019, wineId: uuid("8", n), wineName: "River Red", producerId: uuid("9", n), producerName: "Example Estate", countryCode: null, ...overrides };
}

describe("POST /api/pilot/receiving/match", () => {
  beforeEach(() => {
    vi.restoreAllMocks(); createClientMock.mockReset(); listApproved.mockReset();
    createClientMock.mockResolvedValue(fakeScopeClient());
    listApproved.mockResolvedValue([approved(1)]);
  });

  it("returns 401 without a session and 403 without a grant that covers the venue, and reads no catalog", async () => {
    createClientMock.mockResolvedValueOnce(fakeScopeClient({ user: null }));
    expect((await matchDelivery(post({ rows: [row(1)] }))).status).toBe(401);
    createClientMock.mockResolvedValueOnce(fakeScopeClient({ grants: { data: [fakeVenueGrant({ revoked_at: "2026-09-08T00:00:00.000Z" })], error: null } }));
    const denied = await matchDelivery(post({ rows: [row(1)] }));
    expect(denied.status).toBe(403);
    expect(denied.headers.get("cache-control")).toBe("no-store");
    createClientMock.mockResolvedValueOnce(fakeScopeClient());
    expect((await matchDelivery(post({ rows: [row(1)] }, `?businessId=${FAKE_BUSINESS_B}&venueId=${FAKE_VENUE_B1}`))).status).toBe(403);
    expect(listApproved).not.toHaveBeenCalled();
  });
  it("asks which venue when the session has more than one", async () => {
    createClientMock.mockResolvedValue(fakeScopeClient(FAKE_TWO_CONTEXTS));
    const response = await matchDelivery(post({ rows: [row(1)] }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "pilot_context_required" });
    expect(listApproved).not.toHaveBeenCalled();
  });
  it("matches 100 rows with one read of this venue's catalog", async () => {
    const response = await matchDelivery(post({ rows: Array.from({ length: 100 }, (_, index) => row(index)) }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.scope).toMatchObject({ businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1, actorUserId: FAKE_USER });
    expect(body.matches).toHaveLength(100);
    expect(body.matches[0]).toMatchObject({ id: uuid("6", 0), preselected: true, suggestions: [{ differs: [], confirmable: true, candidate: { packageId: uuid("4", 1), volumeMl: 750 } }] });
    expect(listApproved).toHaveBeenCalledTimes(1);
    expect(listApproved).toHaveBeenCalledWith({ businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 });
  });
  it("compares the producer and wine columns with their own fields", async () => {
    listApproved.mockResolvedValue([approved(1, { producerName: "River Red", wineName: "Example Estate" })]);
    const { matches } = await (await matchDelivery(post({ rows: [{ ...row(1), producer: "Example Estate", wine: "River Red" }] }))).json();
    expect(matches[0].preselected).toBe(false);
  });
  it("never returns another venue's wines, even if the catalog read returned some", async () => {
    listApproved.mockResolvedValue([approved(2, { venueId: FAKE_VENUE_B1 }), approved(3, { businessId: FAKE_BUSINESS_B })]);
    expect((await (await matchDelivery(post({ rows: [row(1)] }))).json()).matches).toEqual([{ id: uuid("6", 1), preselected: false, suggestions: [] }]);
  });
  it("returns a wrong vintage as a suggestion that is not preselected, and no cost or source columns", async () => {
    const text = await (await matchDelivery(post({ rows: [row(1, "Example Estate River Red 2021 750ml")] }))).text();
    expect(JSON.parse(text).matches).toMatchObject([{ preselected: false, suggestions: [{ differs: ["vintage"] }] }]);
    expect(text).not.toMatch(/cost|currency|releaseId|producerId/);
  });
  it("refuses a body it can't use before reading the catalog", async () => {
    for (const body of [{}, { rows: [] }, { rows: Array.from({ length: 101 }, (_, index) => row(index)) }, { rows: [row(1), row(1)] }, { rows: [row(1, "  ")] }, { rows: [row(1, "x".repeat(201))] },
      { rows: [{ ...row(1), venueId: FAKE_VENUE_B1 }] }, { rows: [row(1)], venueId: FAKE_VENUE_B1 }, { rows: [{ id: "1", text: "Red" }] }, { rows: [{ ...row(1), producer: "Example Estate" }] }, { rows: [{ ...row(1), producer: "x".repeat(401), wine: "Red" }] }, "not json"]) {
      expect((await matchDelivery(post(body))).status).toBe(400);
    }
    expect((await matchDelivery(post(" ".repeat(MATCH_BODY_LIMIT + 1)))).status).toBe(413);
    expect(listApproved).not.toHaveBeenCalled();
  });
  it("reports a catalog fault as unavailable without describing it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    listApproved.mockRejectedValue(new Error("private detail"));
    const response = await matchDelivery(post({ rows: [row(1)] }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ message: "Pilot data is temporarily unavailable." });
    expect(JSON.stringify(log.mock.calls)).not.toContain("private detail");
  });
});

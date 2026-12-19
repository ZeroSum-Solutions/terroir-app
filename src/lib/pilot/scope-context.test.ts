import { describe, expect, it } from "vitest";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import {
  FAKE_ACTOR, FAKE_BUSINESS_A, FAKE_BUSINESS_B, FAKE_TWO_CONTEXTS, FAKE_USER,
  FAKE_VENUE_A1, FAKE_VENUE_B1, fakeScopeClient, fakeVenueGrant, type FakeScopeOptions,
} from "@/test/fixtures/pilot-scope-client";
import { NO_STORE, PILOT_UUID, pilotJson, resolvePilotScope } from "./scope-context";

const venueA2 = "20000000-0000-0000-0000-00000000000a";
const venueA1Row = { id: FAKE_VENUE_A1, business_id: FAKE_BUSINESS_A, name: "Venue A1" };
const venueA2Row = { id: venueA2, business_id: FAKE_BUSINESS_A, name: "Venue A2" };
const venues = { data: [venueA1Row, venueA2Row], error: null };
const wide = fakeVenueGrant({ scope_kind: "business_all", venue_id: null, role_label: "owner" });
const contextA = {
  businessId: FAKE_BUSINESS_A, businessName: "Business A",
  venueId: FAKE_VENUE_A1, venueName: "Venue A1", role: "staff",
};
const contextB = {
  businessId: FAKE_BUSINESS_B, businessName: "Business B",
  venueId: FAKE_VENUE_B1, venueName: "Venue B1", role: "owner",
};
const identity = { actorUserId: FAKE_USER, actorId: FAKE_ACTOR };
const selector = (business: string, venue: string) => `?businessId=${business}&venueId=${venue}`;
const grants = (...data: unknown[]) => ({ data, error: null });
const request = (query = "") => new Request(`http://localhost/api/pilot/catalog${query}`);

function resolve(options: FakeScopeOptions = {}, query = "") {
  return resolvePilotScope(request(query), fakeScopeClient(options) as unknown as ReceivingDb);
}

async function response(options: FakeScopeOptions, query = "") {
  const result = await resolve(options, query);
  if (result.kind !== "response") throw new Error("Expected a scope response");
  return result.response;
}

describe("authenticated pilot scope", () => {
  it("returns 401 without a signed-in user", async () => {
    expect((await response({ user: null })).status).toBe(401);
  });

  it.each([0, 500, 503])("returns 503 for auth service status %i", async (status) => {
    expect((await response({ authError: { status } })).status).toBe(503);
  });

  it("returns 401 for a rejected session", async () => {
    expect((await response({ authError: { status: 403 } })).status).toBe(401);
  });

  it("returns 403 when the signed-in user has no visible grants", async () => {
    // This reader relies on actor-scoped grant visibility and never queries actors.
    const fake = fakeScopeClient({ grants: grants() });
    const result = await resolvePilotScope(request(), fake as unknown as ReceivingDb);
    expect(result).toMatchObject({ kind: "response", response: { status: 403 } });
    expect(fake.from).not.toHaveBeenCalledWith("actors");
  });

  it("requests active business catalog grants and business tenants", async () => {
    const fake = fakeScopeClient();
    await resolvePilotScope(request(), fake as unknown as ReceivingDb);
    const query = (table: string) => fake.from.mock.results[
      fake.from.mock.calls.findIndex(([name]) => name === table)
    ].value;
    const grantQuery = query("scope_grants");
    // The first (here the only) page of each read also asks for the exact count.
    expect(grantQuery.select).toHaveBeenCalledWith(
      "actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,revoked_at",
      { count: "exact" },
    );
    expect(grantQuery.eq).toHaveBeenCalledWith("tenant_kind", "business");
    expect(grantQuery.eq).toHaveBeenCalledWith("can_view_catalog", true);
    expect(grantQuery.is).toHaveBeenCalledWith("revoked_at", null);
    expect(query("tenants").eq).toHaveBeenCalledWith("kind", "business");
    expect(query("venues").select).toHaveBeenCalledWith("id,name,business_id", { count: "exact" });
  });
});

describe("business and venue selectors", () => {
  it.each([
    ["malformed business", selector("bad", FAKE_VENUE_A1)],
    ["malformed venue", selector(FAKE_BUSINESS_A, "bad")],
    ["business only", `?businessId=${FAKE_BUSINESS_A}`],
    ["venue only", `?venueId=${FAKE_VENUE_A1}`],
    ["duplicate business", selector(FAKE_BUSINESS_A, FAKE_VENUE_A1) + `&businessId=${FAKE_BUSINESS_A}`],
    ["duplicate venue", selector(FAKE_BUSINESS_A, FAKE_VENUE_A1) + `&venueId=${FAKE_VENUE_A1}`],
  ])("returns 400 for %s even with one available context", async (_, query) => {
    expect((await response({}, query)).status).toBe(400);
  });

  it("accepts uppercase UUID syntax and matches the selected venue in lowercase", async () => {
    // The selector is lowercased before the lookup: database ids are lowercase.
    expect(PILOT_UUID.safeParse(venueA2.toUpperCase()).success).toBe(true);
    const options = { grants: grants(wide), venues };
    expect(await resolve(options, selector(FAKE_BUSINESS_A, venueA2.toUpperCase())))
      .toMatchObject({ kind: "resolved", context: { venueId: venueA2 } });
  });
});

describe("catalog grant coverage", () => {
  it("admits both venues of one business with business_all", async () => {
    for (const venue of venues.data) {
      const result = await resolve({ grants: grants(wide), venues }, selector(FAKE_BUSINESS_A, venue.id));
      expect(result).toMatchObject({ kind: "resolved", context: { venueId: venue.id, role: "owner" } });
    }
  });

  it("rejects a different venue of the same business with an exact grant", async () => {
    expect((await response({ venues }, selector(FAKE_BUSINESS_A, venueA2))).status).toBe(403);
  });

  it("rejects a business_all grant from another business", async () => {
    const other = { ...wide, tenant_id: FAKE_BUSINESS_B };
    expect((await response({ grants: grants(other) })).status).toBe(403);
  });

  it("rejects a mismatched business even when the selected venue matches", async () => {
    expect((await response(FAKE_TWO_CONTEXTS, selector(FAKE_BUSINESS_B, FAKE_VENUE_A1))).status).toBe(403);
  });

  it.each([
    ["revoked grant", { revoked_at: "2026-01-01T00:00:00Z" }],
    ["owner without catalog access", { role_label: "owner", can_view_catalog: false }],
    ["personal tenant", { tenant_kind: "personal" }],
    ["personal scope", { scope_kind: "personal" }],
  ])("rejects a returned %s", async (_, overrides) => {
    expect((await response({ grants: grants(fakeVenueGrant(overrides)) })).status).toBe(403);
  });

  it.each(["businesses", "venues"])("returns 403 without visible %s", async (relation) => {
    expect((await response({ [relation]: { data: [], error: null } })).status).toBe(403);
  });

  it("displays the venue role over the business role without returning capability flags", async () => {
    const exact = fakeVenueGrant({ can_receive: false });
    expect(await resolve({ grants: grants(wide, exact) })).toStrictEqual({
      kind: "resolved", ...identity, context: contextA,
    });
  });

  it("ignores the venue role when only the business grant allows catalog access", async () => {
    const exact = fakeVenueGrant({ can_view_catalog: false });
    expect(await resolve({ grants: grants(exact, wide) })).toMatchObject({
      kind: "resolved", context: { role: "owner" },
    });
  });
});

describe("pilot context selection", () => {
  it("auto-selects the only covered venue without selectors", async () => {
    expect(await resolve({ venues })).toStrictEqual({ kind: "resolved", ...identity, context: contextA });
  });

  it("returns 409 for several contexts without exposing either actor identity", async () => {
    const result = await resolve(FAKE_TWO_CONTEXTS);
    if (result.kind !== "response") throw new Error("Expected a context choice");
    expect(result.response.status).toBe(409);
    expect(result.contextIdentity).toEqual(identity);
    expect(result.contexts).toEqual([contextA, contextB]);
    expect(await result.response.json()).toEqual({
      code: "pilot_context_required", message: "Select a business and venue.", contexts: [contextA, contextB],
    });
    expect(result.response.headers.get("cache-control")).toBe("no-store");
    expect(result.response.headers.get("vary")).toBe("Cookie");
  });

  it("resolves the selected pair among multiple contexts", async () => {
    expect(await resolve(FAKE_TWO_CONTEXTS, selector(FAKE_BUSINESS_B, FAKE_VENUE_B1)))
      .toStrictEqual({ kind: "resolved", ...identity, context: contextB });
  });

  const otherActor = "50000000-0000-0000-0000-00000000000b";
  const mixed = { venues, grants: grants(fakeVenueGrant(), fakeVenueGrant({ actor_id: otherActor, venue_id: venueA2 })) };

  it("returns 503 for an unselected list with inconsistent actor IDs", async () => {
    expect((await response(mixed)).status).toBe(503);
  });

  it("takes the selected grant's actor ID before checking list consistency", async () => {
    // Mixed actors simulate a transport outside the reader's assumed visibility contract.
    expect(await resolve(mixed, selector(FAKE_BUSINESS_A, venueA2))).toMatchObject({
      kind: "resolved", actorUserId: FAKE_USER, actorId: otherActor, context: { venueId: venueA2 },
    });
  });
});

it("pilotJson returns the supplied status and message with no-store and Cookie variation", async () => {
  expect(NO_STORE).toEqual({ "Cache-Control": "no-store", Vary: "Cookie" });
  const result = pilotJson("Denied", 403);
  expect(result.status).toBe(403);
  expect(await result.json()).toEqual({ message: "Denied" });
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(result.headers.get("vary")).toBe("Cookie");
});

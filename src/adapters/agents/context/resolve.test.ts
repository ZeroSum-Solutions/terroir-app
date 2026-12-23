import { describe, expect, it, vi } from "vitest";

import { AGENT_POLICY } from "@/domains/agents/context";

import { AGENT_POLICY_REVISION } from "./facts";
import { agentRequest, businessGrant, fakeClient, grant, IDS, world } from "./fake-client.test-helper";
import { contextIn, fixedId, resolveIn } from "./resolve.test-helper";

describe("resolveAgentContext", () => {
  it("builds the context from the session, the resolved venue and the covering grant", async () => {
    const built = await contextIn(world([grant({ can_receive: true })]));
    expect(built).toEqual({
      version: 1,
      actor: {
        userId: IDS.user, memberId: IDS.actor, role: "staff",
        capabilities: ["can_receive", "can_view_catalog"], grantRevision: expect.stringMatching(/^grants-[0-9a-f]{64}$/),
      },
      place: { businessId: IDS.business, venueId: IDS.venue, timezone: "UTC" },
      screen: { route: "/pilot" },
      conversation: { id: "00000000-0000-4000-8000-00000000c0c0", turn: 1 },
      limits: { ...AGENT_POLICY.roles.staff, canSeeCost: false },
      policyRevision: AGENT_POLICY_REVISION,
    });
    expect(AGENT_POLICY_REVISION).toMatch(/^policy-[0-9a-f]{64}$/);
  });

  it("uses the time zone this venue has set, never another venue's, and stops when it can't be read", async () => {
    const settings = (venue_id: string, time_zone: string | null) => ({ venue_id, owner_tenant_id: IDS.business, time_zone });
    const zoneWith = async (...rows: ReturnType<typeof settings>[]) => (await contextIn(world([grant({})], { pilot_venue_settings: rows }))).place.timezone;
    expect(await zoneWith(settings(IDS.otherVenue, "Asia/Tokyo"), settings(IDS.venue, "America/New_York"))).toBe("America/New_York");
    expect(await zoneWith(settings(IDS.otherVenue, "Asia/Tokyo"))).toBe("UTC");
    expect(await zoneWith(settings(IDS.venue, null))).toBe("UTC");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = await resolveIn(world([grant({})]), {}, { client: { failing: ["pilot_venue_settings"] } });
    expect(failed.result).toMatchObject({ kind: "response", response: { status: 503 } });
    errors.mockRestore();
  });

  it("takes cost visibility from the server's grant, never from the hint", async () => {
    const withCost = await contextIn(world([grant({ view_cost: true })]));
    expect(withCost.limits.canSeeCost).toBe(true);
    const without = await contextIn(world([grant({})]), { route: "/pilot", canSeeCost: true, capabilities: ["view_cost"] });
    expect(without.limits.canSeeCost).toBe(false);
    expect(without.actor.capabilities).toEqual(["can_view_catalog"]);
  });

  it("ignores a venue named in the hint", async () => {
    const tables = world([grant({}), grant({ id: IDS.grantOtherVenue, venue_id: IDS.otherVenue, role_label: "owner" })]);
    const built = await contextIn(tables, { route: "/pilot", businessId: IDS.business, venueId: IDS.otherVenue, role: "owner" });
    expect(built.place.venueId).toBe(IDS.venue);
    expect(built.actor.role).toBe("staff");
  });

  it("keeps a bottle in this venue and drops one in another venue the actor can also read", async () => {
    const tables = world([grant({}), grant({ id: IDS.grantOtherVenue, venue_id: IDS.otherVenue })]);
    const here = await contextIn(tables, { route: "/pilot/bottles", entity: { kind: "bottle", id: IDS.bottleHere } });
    expect(here.screen.entity).toEqual({ kind: "bottle", id: IDS.bottleHere });
    const there = await contextIn(tables, { route: "/pilot/bottles", entity: { kind: "bottle", id: IDS.bottleThere } });
    expect(there.screen).toEqual({ route: "/pilot/bottles" });
  });

  it("checks wines against this venue's approved catalog", async () => {
    const { result, queries } = await resolveIn(world([grant({})]), { route: "/pilot", entity: { kind: "wine", id: IDS.wine } });
    expect(result).toMatchObject({ kind: "resolved", context: { screen: { route: "/pilot" } } });
    expect(result.kind === "resolved" && "entity" in result.context.screen).toBe(false);
    expect(queries.find((query) => query.table === "pilot_v1_approved_catalog")?.filters).toEqual([
      ["wine_id", IDS.wine], ["business_id", IDS.business], ["venue_id", IDS.venue],
    ]);

    const approvedHere = world([grant({})]);
    approvedHere.pilot_v1_approved_catalog.push({ approval_id: "approval-2", package_id: "package-2", wine_id: IDS.wine,
      business_id: IDS.business, venue_id: IDS.venue });
    const kept = await contextIn(approvedHere, { route: "/pilot", entity: { kind: "wine", id: IDS.wine } });
    expect(kept.screen.entity).toEqual({ kind: "wine", id: IDS.wine });
  });

  it("drops the entity when the lookup fails", async () => {
    const lookup = vi.fn(async () => { throw new Error("down"); });
    const built = await contextIn(world([grant({})]), { route: "/pilot", entity: { kind: "bottle", id: IDS.bottleHere } },
      { options: { ...fixedId, entityLookup: lookup } });
    expect(lookup).toHaveBeenCalledOnce();
    expect(built.screen.entity).toBeUndefined();
  });

  it("hands a claimed conversation id and both identities to the resolver", async () => {
    const claimed = "00000000-0000-4000-8000-00000000c1c1";
    const conversation = vi.fn(async () => ({ id: claimed, turn: 3 }));
    const built = await contextIn(world([grant({})]), { route: "/pilot", conversationId: claimed }, { options: { conversation } });
    expect(conversation).toHaveBeenCalledWith(claimed, {
      actorUserId: IDS.user, actorId: IDS.actor, businessId: IDS.business, venueId: IDS.venue,
    });
    expect(built.conversation).toEqual({ id: claimed, turn: 3 });
  });

  it("fails closed without a conversation resolver: a new conversation, never the claimed id", async () => {
    const claimed = "00000000-0000-4000-8000-00000000c1c1";
    const fresh = await contextIn(world([grant({})]), { route: "/pilot", conversationId: claimed });
    expect(fresh.conversation).toEqual({ id: "00000000-0000-4000-8000-00000000c0c0", turn: 1 });
    const random = await contextIn(world([grant({})]), { route: "/pilot", conversationId: claimed }, { options: {} });
    expect(random.conversation.id).not.toBe(claimed);
    expect(random.conversation.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("returns the scope resolver's answers unchanged", async () => {
    expect((await resolveIn(world([grant({})]), {}, { client: { userId: null } })).result).toMatchObject({
      kind: "response", response: { status: 401 },
    });
    const twoVenues = world([grant({}), grant({ id: IDS.grantOtherVenue, venue_id: IDS.otherVenue })]);
    const unselected = new Request("http://localhost/api/pilot/agent");
    expect((await resolveIn(twoVenues, {}, { request: unselected })).result)
      .toMatchObject({ kind: "response", response: { status: 409 } });
    expect((await resolveIn(world([grant({})]), {}, { request: agentRequest(IDS.otherVenue) })).result)
      .toMatchObject({ kind: "response", response: { status: 403 } });
  });

  it("denies a disabled actor, an archived business and an archived venue", async () => {
    const disabled = world([grant({})]);
    disabled.actors[0].disabled_at = "2026-02-01T00:00:00+00:00";
    const archivedBusiness = world([grant({})]);
    archivedBusiness.tenants[0].archived_at = "2026-02-01T00:00:00+00:00";
    const archivedVenue = world([grant({})]);
    archivedVenue.venues[0].archived_at = "2026-02-01T00:00:00+00:00";
    for (const tables of [disabled, archivedBusiness, archivedVenue]) {
      expect((await resolveIn(tables)).result).toMatchObject({ kind: "response", response: { status: 403 } });
    }
  });

  it("answers 503 when a source fails", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = await resolveIn(world([grant({})]), {}, { client: { failing: ["actors"] } });
    expect(failed.result).toMatchObject({ kind: "response", response: { status: 503 } });
    errors.mockRestore();
  });

  it("refuses to build a fake world the database forbids", () => {
    expect(() => fakeClient(world([grant({}), grant({ id: IDS.grantOtherVenue })]))).toThrow(/two active venue grants/);
    expect(() => fakeClient(world([businessGrant(), businessGrant({ id: IDS.grantOtherVenue })]))).toThrow(/two active business_all/);
    expect(() => fakeClient(world([grant({ scope_kind: "business_all" })]))).toThrow(/impossible grant shape/);
  });
});

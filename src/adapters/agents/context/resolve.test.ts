import { describe, expect, it, vi } from "vitest";

import { AGENT_POLICY, privateCacheKey, type AgentContext } from "@/domains/agents/context";

import { AGENT_POLICY_REVISION } from "./facts";
import { agentRequest, fakeClient, grant, IDS, world, type FakeTables } from "./fake-client.test-helper";
import { resolveAgentContext, type ResolveAgentContextOptions } from "./resolve";

const fixedId = { newConversationId: () => "00000000-0000-4000-8000-00000000c0c0" };

async function resolve(tables: FakeTables, hint: unknown = { route: "/pilot" },
  options: ResolveAgentContextOptions = fixedId, request = agentRequest(), userId?: string | null) {
  const { client, queries } = fakeClient(tables, { userId });
  const result = await resolveAgentContext(request, client, hint, options);
  return { result, queries };
}

async function context(tables: FakeTables, hint?: unknown, options?: ResolveAgentContextOptions): Promise<AgentContext> {
  const { result } = await resolve(tables, hint, options);
  if (result.kind !== "resolved") throw new Error(`expected a context, got ${result.response.status}`);
  return result.context;
}

describe("resolveAgentContext", () => {
  it("builds the context from the session, the resolved venue and the covering grant", async () => {
    const built = await context(world([grant({ can_receive: true })]));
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

  it("speaks for one grant: the venue grant wins and capabilities are not pooled", async () => {
    const built = await context(world([
      grant({ id: IDS.grantVenue, role_label: "staff", can_count: true }),
      grant({ id: IDS.grantBusiness, scope_kind: "business_all", venue_id: null, role_label: "owner",
        can_receive: true, view_cost: true }),
    ]));
    expect(built.actor.role).toBe("staff");
    expect(built.actor.capabilities).toEqual(["can_count", "can_view_catalog"]);
    expect(built.limits.canSeeCost).toBe(false);
  });

  it("chooses the same grant whatever order the rows come back in", async () => {
    const low = grant({ id: IDS.grantVenue, can_count: true });
    const high = grant({ id: IDS.grantOtherVenue, can_receive: true });
    const forward = await context(world([low, high]));
    const backward = await context(world([high, low]));
    expect(forward.actor.capabilities).toEqual(["can_count", "can_view_catalog"]);
    expect(backward.actor).toEqual(forward.actor);
  });

  it("takes cost visibility from the server's grant, never from the hint", async () => {
    const withCost = await context(world([grant({ view_cost: true })]));
    expect(withCost.limits.canSeeCost).toBe(true);
    const without = await context(world([grant({})]), { route: "/pilot", canSeeCost: true, capabilities: ["view_cost"] });
    expect(without.limits.canSeeCost).toBe(false);
    expect(without.actor.capabilities).toEqual(["can_view_catalog"]);
  });

  it("ignores a venue named in the hint", async () => {
    const tables = world([grant({}), grant({ id: IDS.grantOtherVenue, venue_id: IDS.otherVenue, role_label: "owner" })]);
    const built = await context(tables, { route: "/pilot", businessId: IDS.business, venueId: IDS.otherVenue, role: "owner" });
    expect(built.place.venueId).toBe(IDS.venue);
    expect(built.actor.role).toBe("staff");
  });

  it("keeps a bottle in this venue and drops one in another venue the actor can also read", async () => {
    const tables = world([grant({}), grant({ id: IDS.grantOtherVenue, venue_id: IDS.otherVenue })]);
    const here = await context(tables, { route: "/pilot/bottles", entity: { kind: "bottle", id: IDS.bottleHere } });
    expect(here.screen.entity).toEqual({ kind: "bottle", id: IDS.bottleHere });
    const there = await context(tables, { route: "/pilot/bottles", entity: { kind: "bottle", id: IDS.bottleThere } });
    expect(there.screen).toEqual({ route: "/pilot/bottles" });
  });

  it("checks wines against this venue's approved catalog", async () => {
    const { result, queries } = await resolve(world([grant({})]), { route: "/pilot", entity: { kind: "wine", id: IDS.wine } });
    expect(result).toMatchObject({ kind: "resolved", context: { screen: { route: "/pilot" } } });
    expect(result.kind === "resolved" && "entity" in result.context.screen).toBe(false);
    expect(queries.find((query) => query.table === "pilot_v1_approved_catalog")?.filters).toEqual([
      ["wine_id", IDS.wine], ["business_id", IDS.business], ["venue_id", IDS.venue],
    ]);

    const approvedHere = world([grant({})]);
    approvedHere.pilot_v1_approved_catalog.push({ approval_id: "approval-2", package_id: "package-2", wine_id: IDS.wine,
      business_id: IDS.business, venue_id: IDS.venue });
    const kept = await context(approvedHere, { route: "/pilot", entity: { kind: "wine", id: IDS.wine } });
    expect(kept.screen.entity).toEqual({ kind: "wine", id: IDS.wine });
  });

  it("drops the entity when the lookup fails", async () => {
    const lookup = vi.fn(async () => { throw new Error("down"); });
    const built = await context(world([grant({})]), { route: "/pilot", entity: { kind: "bottle", id: IDS.bottleHere } },
      { ...fixedId, entityLookup: lookup });
    expect(lookup).toHaveBeenCalledOnce();
    expect(built.screen.entity).toBeUndefined();
  });

  it("changes the grant revision, and so the cache key, when a capability flips", async () => {
    const before = await context(world([grant({})]));
    const after = await context(world([grant({ can_count: true })]));
    const widened = await context(world([grant({}), grant({ id: IDS.grantBusiness, scope_kind: "business_all", venue_id: null })]));
    expect(after.actor.grantRevision).not.toBe(before.actor.grantRevision);
    expect(widened.actor.grantRevision).not.toBe(before.actor.grantRevision);
    expect(privateCacheKey(after, "stock")).not.toBe(privateCacheKey(before, "stock"));
    expect((await context(world([grant({})]))).actor.grantRevision).toBe(before.actor.grantRevision);
  });

  it("gives two members of one venue different keys", async () => {
    const first = await context(world([grant({})]));
    const second = await context(world([grant({ id: IDS.grantOtherVenue, actor_id: IDS.otherActor, view_cost: true })]));
    expect(second.actor.memberId).toBe(IDS.otherActor);
    expect(privateCacheKey(first, "stock")).not.toBe(privateCacheKey(second, "stock"));
  });

  it("hands a claimed conversation id to the resolver and never trusts it alone", async () => {
    const claimed = "00000000-0000-4000-8000-00000000c1c1";
    const conversation = vi.fn(async () => ({ id: claimed, turn: 3 }));
    const built = await context(world([grant({})]), { route: "/pilot", conversationId: claimed }, { conversation });
    expect(conversation).toHaveBeenCalledWith(claimed, {
      actorUserId: IDS.user, actorId: IDS.actor, businessId: IDS.business, venueId: IDS.venue,
    });
    expect(built.conversation).toEqual({ id: claimed, turn: 3 });

    const fresh = await context(world([grant({})]), { route: "/pilot", conversationId: claimed });
    expect(fresh.conversation).toEqual({ id: "00000000-0000-4000-8000-00000000c0c0", turn: 1 });
  });

  it("returns the scope resolver's answers unchanged", async () => {
    expect((await resolve(world([grant({})]), {}, fixedId, agentRequest(), null)).result).toMatchObject({
      kind: "response", response: { status: 401 },
    });
    const twoVenues = world([grant({}), grant({ id: IDS.grantOtherVenue, venue_id: IDS.otherVenue })]);
    const unselected = new Request("http://localhost/api/pilot/agent");
    const { result } = await resolve(twoVenues, {}, fixedId, unselected);
    expect(result).toMatchObject({ kind: "response", response: { status: 409 } });
    expect((await resolve(world([grant({})]), {}, fixedId, agentRequest(IDS.otherVenue))).result)
      .toMatchObject({ kind: "response", response: { status: 403 } });
  });

  it("denies an archived venue and answers 503 when a source fails", async () => {
    const archived = world([grant({})]);
    archived.venues = archived.venues.map((venue) => ({ ...venue, archived_at: "2026-02-01T00:00:00+00:00" }));
    expect((await resolve(archived)).result).toMatchObject({ kind: "response", response: { status: 403 } });

    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { client } = fakeClient(world([grant({})]), { failing: ["actors"] });
    const failed = await resolveAgentContext(agentRequest(), client, {}, fixedId);
    expect(failed).toMatchObject({ kind: "response", response: { status: 503 } });
    errors.mockRestore();
  });
});

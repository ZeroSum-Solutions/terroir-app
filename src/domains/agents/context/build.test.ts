import { describe, expect, it } from "vitest";

import { buildAgentContext, type VerifiedAgentFacts } from "./build";
import { agentContextSchema, type AgentEntity } from "./contract";
import { AGENT_POLICY } from "./policy";

const BUSINESS = "00000000-0000-4000-8000-0000000000b1";
const VENUE = "00000000-0000-4000-8000-0000000000c1";
const OTHER_VENUE = "00000000-0000-4000-8000-0000000000c2";
const BOTTLE = "00000000-0000-4000-8000-0000000000d1";

function facts(overrides: Partial<VerifiedAgentFacts> = {}): VerifiedAgentFacts {
  return {
    actor: {
      userId: "00000000-0000-4000-8000-0000000000a1",
      memberId: "00000000-0000-4000-8000-0000000000a2",
      role: "staff",
      capabilities: ["can_view_catalog", "can_receive"],
      grantRevision: "grants-1",
    },
    place: { businessId: BUSINESS, venueId: VENUE, timezone: "UTC" },
    canSeeCost: false,
    policyRevision: "policy-1",
    conversation: { id: "00000000-0000-4000-8000-0000000000e1", turn: 1 },
    ...overrides,
  };
}

const nothingVisible = () => false;

describe("buildAgentContext", () => {
  it("builds a version 1 context from the server facts", () => {
    const context = buildAgentContext({ facts: facts(), hint: { route: "/pilot/count" }, isEntityVisible: nothingVisible });
    expect(agentContextSchema.parse(context)).toEqual(context);
    expect(context).toEqual({
      version: 1,
      actor: {
        userId: "00000000-0000-4000-8000-0000000000a1",
        memberId: "00000000-0000-4000-8000-0000000000a2",
        role: "staff",
        capabilities: ["can_receive", "can_view_catalog"],
        grantRevision: "grants-1",
      },
      place: { businessId: BUSINESS, venueId: VENUE, timezone: "UTC" },
      screen: { route: "/pilot/count" },
      conversation: { id: "00000000-0000-4000-8000-0000000000e1", turn: 1 },
      limits: { ...AGENT_POLICY.roles.staff, canSeeCost: false },
      policyRevision: "policy-1",
    });
  });

  it("ignores identity, venue, capabilities, limits and cost claimed by the hint", () => {
    const context = buildAgentContext({
      facts: facts(),
      hint: {
        route: "/pilot/cellar",
        businessId: "00000000-0000-4000-8000-0000000000b9",
        venueId: OTHER_VENUE,
        userId: "attacker",
        role: "owner",
        capabilities: ["view_cost", "enter_cost"],
        canSeeCost: true,
        limits: { maxToolCalls: 999, maxRows: 999_999, canSeeCost: true },
        conversation: { id: "claimed", turn: 99 },
      },
      isEntityVisible: nothingVisible,
    });
    expect(context.place).toEqual({ businessId: BUSINESS, venueId: VENUE, timezone: "UTC" });
    expect(context.actor.role).toBe("staff");
    expect(context.actor.capabilities).not.toContain("view_cost");
    expect(context.limits).toEqual({ ...AGENT_POLICY.roles.staff, canSeeCost: false });
    expect(context.conversation).toEqual({ id: "00000000-0000-4000-8000-0000000000e1", turn: 1 });
    expect(context.screen).toEqual({ route: "/pilot/cellar" });
  });

  it("keeps an entity only when the server says the actor may see it", () => {
    const entity = { kind: "bottle", id: BOTTLE.toUpperCase() };
    const asked: AgentEntity[] = [];
    const kept = buildAgentContext({
      facts: facts(), hint: { route: "/pilot/bottles", entity },
      isEntityVisible: (candidate) => { asked.push(candidate); return candidate.id === BOTTLE; },
    });
    expect(asked).toEqual([{ kind: "bottle", id: BOTTLE }]);
    expect(kept.screen.entity).toEqual({ kind: "bottle", id: BOTTLE });

    const dropped = buildAgentContext({ facts: facts(), hint: { route: "/pilot/bottles", entity }, isEntityVisible: nothingVisible });
    expect(dropped.screen).toEqual({ route: "/pilot/bottles" });
  });

  it("drops the entity when the visibility check throws or answers non-true", () => {
    const hint = { route: "/pilot/bottles", entity: { kind: "bottle", id: BOTTLE } };
    const thrown = buildAgentContext({ facts: facts(), hint, isEntityVisible: () => { throw new Error("down"); } });
    expect(thrown.screen.entity).toBeUndefined();
    const truthy = buildAgentContext({ facts: facts(), hint, isEntityVisible: () => 1 as unknown as boolean });
    expect(truthy.screen.entity).toBeUndefined();
  });

  it("drops a malformed entity without asking, and keeps the route", () => {
    for (const entity of [{ kind: "invoice", id: BOTTLE }, { kind: "bottle", id: "1 or 1=1" }, "bottle", null]) {
      const context = buildAgentContext({
        facts: facts(), hint: { route: "/pilot", entity },
        isEntityVisible: () => { throw new Error("must not be asked"); },
      });
      expect(context.screen).toEqual({ route: "/pilot" });
    }
  });

  it("shows cost only when the server allows it and the grant lists view_cost", () => {
    const allowed = facts({ canSeeCost: true, actor: { ...facts().actor, capabilities: ["can_view_catalog", "view_cost"] } });
    expect(buildAgentContext({ facts: allowed, hint: {}, isEntityVisible: nothingVisible }).limits.canSeeCost).toBe(true);

    const noCapability = facts({ canSeeCost: true });
    expect(buildAgentContext({ facts: noCapability, hint: {}, isEntityVisible: nothingVisible }).limits.canSeeCost).toBe(false);

    const serverSaysNo = facts({ canSeeCost: false, actor: allowed.actor });
    expect(buildAgentContext({ facts: serverSaysNo, hint: { canSeeCost: true }, isEntityVisible: nothingVisible })
      .limits.canSeeCost).toBe(false);
  });

  it("never advertises a personal-only capability in a venue context", () => {
    const collector = facts({ actor: { ...facts().actor, capabilities: ["can_view_catalog", "can_manage_collection"] } });
    expect(buildAgentContext({ facts: collector, hint: {}, isEntityVisible: nothingVisible }).actor.capabilities)
      .toEqual(["can_view_catalog"]);
  });

  it("lowercases every UUID in the context", () => {
    const upper = facts({
      actor: { ...facts().actor, userId: facts().actor.userId.toUpperCase(), memberId: facts().actor.memberId.toUpperCase() },
      place: { businessId: BUSINESS.toUpperCase(), venueId: VENUE.toUpperCase(), timezone: "UTC" },
      conversation: { id: "00000000-0000-4000-8000-0000000000E1", turn: 2 },
    });
    const context = buildAgentContext({
      facts: upper, hint: { route: "/pilot", entity: { kind: "wine", id: BOTTLE.toUpperCase() } }, isEntityVisible: () => true,
    });
    const ids = [context.actor.userId, context.actor.memberId, context.place.businessId, context.place.venueId,
      context.conversation.id, context.screen.entity?.id];
    expect(ids).toEqual(ids.map((id) => id?.toLowerCase()));
    expect(context.place.venueId).toBe(VENUE);
  });

  it("gives owners their limits and an unknown role the smallest", () => {
    const owner = facts({ actor: { ...facts().actor, role: "owner" } });
    expect(buildAgentContext({ facts: owner, hint: {}, isEntityVisible: nothingVisible }).limits)
      .toMatchObject(AGENT_POLICY.roles.owner);
    const unknown = facts({ actor: { ...facts().actor, role: "toString" } });
    expect(buildAgentContext({ facts: unknown, hint: {}, isEntityVisible: nothingVisible }).limits)
      .toMatchObject(AGENT_POLICY.unknownRole);
  });

  it("refuses facts that do not fit the contract instead of falling back to the hint", () => {
    const broken = facts({ place: { businessId: "", venueId: VENUE, timezone: "UTC" } });
    expect(() => buildAgentContext({ facts: broken, hint: { businessId: BUSINESS }, isEntityVisible: nothingVisible }))
      .toThrow();
  });
});

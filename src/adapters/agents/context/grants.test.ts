import { describe, expect, it, vi } from "vitest";

import { privateCacheKey } from "@/domains/agents/context";

import { businessGrant, grant, IDS, world, type FakeRow } from "./fake-client.test-helper";
import { contextIn, resolveIn } from "./resolve.test-helper";

const venueId = (index: number) => `00000000-0000-4000-9000-${index.toString(16).padStart(12, "0")}`;

describe("agent context grants", () => {
  it("speaks for one grant: the venue grant wins and capabilities are not pooled", async () => {
    const built = await contextIn(world([
      grant({ role_label: "staff", can_count: true }),
      businessGrant({ role_label: "owner", can_receive: true, view_cost: true }),
    ]));
    expect(built.actor.role).toBe("staff");
    expect(built.actor.capabilities).toEqual(["can_count", "can_view_catalog"]);
    expect(built.limits.canSeeCost).toBe(false);
  });

  it("falls back to the business-wide grant when there is no venue grant", async () => {
    const built = await contextIn(world([businessGrant({ role_label: "owner", can_receive: true, view_cost: true })]));
    expect(built.actor.role).toBe("owner");
    expect(built.actor.capabilities).toEqual(["can_receive", "can_view_catalog", "view_cost"]);
    expect(built.limits.canSeeCost).toBe(true);
  });

  it("reads only the two covering scopes, so many other grants cannot truncate the venue grant", async () => {
    // 1,200 grants on other venues of the business, without catalog rights so
    // the scope resolver still sees one context; a business-wide read would be
    // cut at the 1,000-row cap before reaching the venue grant at the end.
    const others: FakeRow[] = Array.from({ length: 1200 }, (_, index) =>
      grant({ id: venueId(index + 10_000), venue_id: venueId(index), can_view_catalog: false, can_receive: true }));
    const tables = world([...others, grant({ can_count: true })]);
    const { result, queries } = await resolveIn(tables);
    expect(result.kind === "resolved" && result.context.actor.capabilities).toEqual(["can_count", "can_view_catalog"]);
    const grantReads = queries.filter((query) => query.table === "scope_grants").slice(1);
    expect(grantReads.map((query) => query.filters)).toEqual(expect.arrayContaining([
      [["actor_id", IDS.actor], ["tenant_id", IDS.business], ["tenant_kind", "business"], ["scope_kind", "venue"],
        ["revoked_at", null], ["venue_id", IDS.venue]],
      [["actor_id", IDS.actor], ["tenant_id", IDS.business], ["tenant_kind", "business"], ["scope_kind", "business_all"],
        ["revoked_at", null], ["venue_id", null]],
    ]));
  });

  it("fails closed when the database returns more than one grant of a kind", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const impossible = world([grant({}), grant({ id: IDS.grantOtherVenue, can_receive: true })]);
    const { result } = await resolveIn(impossible, {}, { client: { impossibleOnPurpose: true } });
    expect(result).toMatchObject({ kind: "response", response: { status: 503 } });
    errors.mockRestore();
  });

  it("never advertises a personal-only capability, but still revises on it", async () => {
    const plain = await contextIn(world([businessGrant({})]));
    const collector = await contextIn(world([businessGrant({ can_manage_collection: true })]));
    expect(collector.actor.capabilities).toEqual(["can_view_catalog"]);
    expect(collector.actor.grantRevision).not.toBe(plain.actor.grantRevision);
  });

  it("changes the grant revision, and so the cache key, when a capability flips or a grant is added", async () => {
    const before = await contextIn(world([grant({})]));
    const after = await contextIn(world([grant({ can_count: true })]));
    const widened = await contextIn(world([grant({}), businessGrant()]));
    expect(after.actor.grantRevision).not.toBe(before.actor.grantRevision);
    expect(widened.actor.grantRevision).not.toBe(before.actor.grantRevision);
    expect(privateCacheKey(after, "stock")).not.toBe(privateCacheKey(before, "stock"));
    expect((await contextIn(world([grant({})]))).actor.grantRevision).toBe(before.actor.grantRevision);
  });

  it("gives two signed-in members of one venue, each with their own actor, different keys", async () => {
    const tables = world([grant({}), grant({ id: IDS.grantOtherActor, actor_id: IDS.otherActor, view_cost: true })]);
    const first = await contextIn(tables);
    const second = await contextIn(tables, undefined, { client: { userId: IDS.otherUser } });
    expect([first.actor.userId, first.actor.memberId]).toEqual([IDS.user, IDS.actor]);
    expect([second.actor.userId, second.actor.memberId]).toEqual([IDS.otherUser, IDS.otherActor]);
    expect(second.actor.capabilities).toEqual(["can_view_catalog", "view_cost"]);
    expect(privateCacheKey(first, "stock")).not.toBe(privateCacheKey(second, "stock"));
  });

  it("gives a reassigned account a different key for the same ledger actor", async () => {
    const before = await contextIn(world([grant({})]));
    const reassigned = world([grant({})]);
    reassigned.actors = [
      { id: IDS.actor, auth_user_id: IDS.otherUser, disabled_at: null },
      { id: IDS.otherActor, auth_user_id: null, disabled_at: null },
    ];
    const after = await contextIn(reassigned, undefined, { client: { userId: IDS.otherUser } });
    expect(after.actor.memberId).toBe(before.actor.memberId);
    expect(after.actor.grantRevision).toBe(before.actor.grantRevision);
    expect(after.actor.userId).toBe(IDS.otherUser);
    expect(privateCacheKey(after, "stock")).not.toBe(privateCacheKey(before, "stock"));
    expect((await resolveIn(reassigned)).result).toMatchObject({ kind: "response", response: { status: 403 } });
  });
});

// @vitest-environment node
//
// Live checks for the server-built agent context against the real schema,
// row-level security and Auth: identity, account reassignment, an
// unauthorized business, a disabled actor, an archived business, overlapping
// venue and business-wide grants with fallback after revocation, and a revoked
// grant. Entity visibility and tenant isolation live in
// agent-context-entities-live.test.ts.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over RUN_PILOT_FRESH_LIVE_TESTS=1,
// FRESH_CANDIDATE_* and its verification marker (see ./live.test-helper.ts). Live
// variables handed over any other way fail the file at load; with none the suite
// is skipped, and a skip is not a pass.
//
// ADMINISTRATIVE ACCESS: the shared fixture's administrative client only
// provisions and cleans up the synthetic Auth users; owner SQL only arranges
// and undoes synthetic rows. Every context is resolved with an ordinary
// signed-in client: no administrative client is ever in the context path.
// Every mutation is undone in a `finally`, in a journaled `onTestFinished`
// restore (the extra business grant) or by the fixture cleanup.
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { privateCacheKey } from "@/domains/agents/context";
import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import {
  actorIdOf, contextOf, insertBusinessGrant, ownerSql, resolveAs, revokeGrant, runLive, signIn, statusOf,
  venueGrantIdOf,
} from "./live.test-helper";

let fixture: PilotFreshFixture;

describe.skipIf(!runLive).sequential("agent context against the live schema, RLS and Auth", () => {
  beforeAll(async () => {
    fixture = await createPilotFreshFixture();
  }, 30_000);

  afterAll(async () => {
    // Nothing here commits stock, so cleanup must remove every row.
    if (fixture) expect((await fixture.cleanup()).kind).toBe("removed");
  }, 30_000);

  test("builds the context from the session, the venue grant and the real policy", async () => {
    const { a } = fixture.ids.businesses;
    const context = contextOf(await resolveAs(await signIn(fixture, "a1"), a, fixture.ids.venues.a1));
    expect(context.actor.userId).toBe(fixture.actors.a1.id.toLowerCase());
    expect(context.actor.memberId).toBe(actorIdOf(fixture, "a1").toLowerCase());
    expect(context.actor.role).toBe("staff");
    expect(context.actor.capabilities).toEqual(expect.arrayContaining(["can_view_catalog", "can_receive"]));
    expect(context.actor.capabilities).not.toContain("view_cost");
    expect(context.limits.canSeeCost).toBe(false);
    expect(context.place).toEqual({ businessId: a.toLowerCase(), venueId: fixture.ids.venues.a1.toLowerCase(), timezone: "UTC" });
  }, 30_000);

  test("selecting a business or venue the actor holds no grant for is refused with 403", async () => {
    const a1 = await signIn(fixture, "a1");
    // Another business entirely, and another venue of the actor's own business.
    expect(statusOf(await resolveAs(a1, fixture.ids.businesses.b, fixture.ids.venues.b1))).toBe(403);
    expect(statusOf(await resolveAs(a1, fixture.ids.businesses.a, fixture.ids.venues.a2))).toBe(403);
    // A real venue paired with the wrong business.
    expect(statusOf(await resolveAs(a1, fixture.ids.businesses.b, fixture.ids.venues.a1))).toBe(403);
  }, 30_000);

  test("a reassigned account keeps the ledger actor but gets a new user id and cache key", async () => {
    const business = fixture.ids.businesses.a;
    const venue = fixture.ids.venues.a2;
    const a2Actor = actorIdOf(fixture, "a2");
    const noGrantActor = actorIdOf(fixture, "noGrant");
    const before = contextOf(await resolveAs(await signIn(fixture, "a2"), business, venue));

    // Move a2's ledger actor to the noGrant Auth user (auth_user_id is UNIQUE,
    // so the noGrant actor lets go of it first).
    ownerSql(`
      update public.actors set auth_user_id = null where id = ${sqlLiteral(noGrantActor)};
      update public.actors set auth_user_id = ${sqlLiteral(fixture.actors.noGrant.id)} where id = ${sqlLiteral(a2Actor)};
    `);
    try {
      const after = contextOf(await resolveAs(await signIn(fixture, "noGrant"), business, venue));
      expect(after.actor.memberId).toBe(before.actor.memberId);
      expect(after.actor.userId).toBe(fixture.actors.noGrant.id.toLowerCase());
      expect(after.actor.userId).not.toBe(before.actor.userId);
      expect(privateCacheKey(after, "stock")).not.toBe(privateCacheKey(before, "stock"));
      // The old account no longer maps to any actor.
      expect(statusOf(await resolveAs(await signIn(fixture, "a2"), business, venue))).toBe(403);
    } finally {
      ownerSql(`
        update public.actors set auth_user_id = ${sqlLiteral(fixture.actors.a2.id)} where id = ${sqlLiteral(a2Actor)};
        update public.actors set auth_user_id = ${sqlLiteral(fixture.actors.noGrant.id)} where id = ${sqlLiteral(noGrantActor)};
      `);
    }
  }, 30_000);

  test("a disabled actor is denied", async () => {
    const actor = actorIdOf(fixture, "a2");
    const client = await signIn(fixture, "a2");
    expect(statusOf(await resolveAs(client, fixture.ids.businesses.a, fixture.ids.venues.a2))).toBe("resolved");
    ownerSql(`update public.actors set disabled_at = now() where id = ${sqlLiteral(actor)};`);
    try {
      expect(statusOf(await resolveAs(client, fixture.ids.businesses.a, fixture.ids.venues.a2))).toBe(403);
    } finally {
      ownerSql(`update public.actors set disabled_at = null where id = ${sqlLiteral(actor)};`);
    }
  }, 30_000);

  test("an archived business is denied", async () => {
    const { b } = fixture.ids.businesses;
    const client = await signIn(fixture, "b1");
    expect(statusOf(await resolveAs(client, b, fixture.ids.venues.b1))).toBe("resolved");
    ownerSql(`update public.tenants set archived_at = now() where id = ${sqlLiteral(b)};`);
    try {
      expect(statusOf(await resolveAs(client, b, fixture.ids.venues.b1))).toBe(403);
    } finally {
      ownerSql(`update public.tenants set archived_at = null where id = ${sqlLiteral(b)};`);
    }
  }, 30_000);

  test("overlapping grants: the venue grant speaks at its venue, and the business grant takes over once it is revoked", async () => {
    // The agent viewer holds a staff, catalog-only venue grant at A1. Give it a
    // wider business-wide grant too; nothing else in this suite uses it.
    const business = fixture.ids.businesses.a;
    insertBusinessGrant(fixture, {
      actor: "agent", businessId: business, role: "owner", viewCost: true, canCount: true, grantedBy: "a1Cost",
    });
    const client = await signIn(fixture, "agent");

    const atVenue = contextOf(await resolveAs(client, business, fixture.ids.venues.a1));
    expect(atVenue.actor.role).toBe("staff");
    expect(atVenue.actor.capabilities).toEqual(["can_view_catalog"]);
    expect(atVenue.limits.canSeeCost).toBe(false);

    const elsewhere = contextOf(await resolveAs(client, business, fixture.ids.venues.a2));
    expect(elsewhere.actor.role).toBe("owner");
    expect(elsewhere.actor.capabilities).toEqual(expect.arrayContaining(["view_cost", "can_count"]));
    expect(elsewhere.limits.canSeeCost).toBe(true);

    revokeGrant(fixture, venueGrantIdOf(fixture, "agent", fixture.ids.venues.a1), "a1Cost");
    const fallback = contextOf(await resolveAs(client, business, fixture.ids.venues.a1));
    expect(fallback.actor.role).toBe("owner");
    expect(fallback.actor.capabilities).toEqual(expect.arrayContaining(["view_cost", "can_count"]));
    expect(fallback.limits.canSeeCost).toBe(true);
    expect(fallback.actor.grantRevision).not.toBe(atVenue.actor.grantRevision);
    expect(privateCacheKey(fallback, "stock")).not.toBe(privateCacheKey(atVenue, "stock"));
  }, 30_000);

  test("a revoked grant is denied", async () => {
    const client = await signIn(fixture, "revoked");
    expect(statusOf(await resolveAs(client, fixture.ids.businesses.a, fixture.ids.venues.a1))).toBe("resolved");
    await fixture.revoke("revoked");
    expect(statusOf(await resolveAs(client, fixture.ids.businesses.a, fixture.ids.venues.a1))).toBe(403);
  }, 30_000);
});

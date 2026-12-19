// @vitest-environment node
//
// Live checks for the server-built agent context against the real schema,
// row-level security and Auth: account reassignment, a revoked grant, a
// disabled actor, an archived business, overlapping venue and business-wide
// grants, and entity visibility for all five entity kinds.
//
// Gated behind RUN_PILOT_FRESH_LIVE_TESTS=1 like agent-viewer-live.test.ts; it
// needs the bootstrapped local stack and the FRESH_CANDIDATE_* variables
// documented in src/test/fixtures/pilot-fresh.ts. Synthetic fixture rows only.
// Every mutation below is undone in a `finally`, and the fixture's cleanup
// removes the whole run, including the extra grant this suite inserts.
//
// A positive delivery lookup commits a real receipt on a SECOND fixture,
// whose cleanup answers `retained` because 0153's history triggers keep
// ledger rows (the pattern agent-viewer-live.test.ts uses). Not covered: a
// POSITIVE bottle or count lookup. A bottle needs a materialize command on a
// received lot, and a count needs a count session under a can_count grant;
// neither payload was verified against a running stack, so for those kinds
// this suite proves only that the scoped query is valid against the real
// tables and that an id the venue does not hold is dropped.
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { AGENT_ENTITY_KINDS, privateCacheKey, type AgentContext, type AgentEntity } from "@/domains/agents/context";
import {
  createPilotFreshFixture,
  type PilotFreshActorName,
  type PilotFreshFixture,
} from "@/test/fixtures/pilot-fresh";
import { loadFreshRuntimeEnv } from "@/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { queryEntity } from "./entity-lookup";
import { resolveAgentContext, type AgentContextResolution } from "./resolve";

const runLive = process.env.RUN_PILOT_FRESH_LIVE_TESTS === "1";

let fixture: PilotFreshFixture;

function ownerSql(sql: string): void {
  const runtime = loadFreshRuntimeEnv();
  runOwnerSql(runtime.dbUrl, runtime.dbOwnerRole, sql);
}

function ownerQuery(sql: string): string[] {
  const runtime = loadFreshRuntimeEnv();
  return runOwnerQuery(runtime.dbUrl, runtime.dbOwnerRole, sql);
}

/** The ledger actor id (public.actors.id) currently bound to an Auth user. */
function actorIdOf(name: PilotFreshActorName): string {
  const [id] = ownerQuery(`select id from public.actors where auth_user_id = ${sqlLiteral(fixture.actors[name].id)}`);
  if (!id) throw new Error(`no actor row for ${name}`);
  return id;
}

/**
 * A client signed in the way a route's server client is: it holds a session,
 * so `auth.getUser()` works and PostgREST reads run as this user under RLS.
 */
async function signIn(name: PilotFreshActorName, target: PilotFreshFixture = fixture): Promise<SupabaseClient> {
  const client = target.createAnonymousClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: target.actors[name].email,
    password: target.actors[name].password,
  });
  if (error || data.user?.id !== target.actors[name].id) throw new Error(`sign-in failed for ${name}`);
  return client;
}

function request(businessId: string, venueId: string): Request {
  return new Request(`http://localhost/api/pilot/agent?businessId=${businessId}&venueId=${venueId}`);
}

async function resolveAs(
  client: SupabaseClient,
  businessId: string,
  venueId: string,
  hint: unknown = { route: "/pilot" },
): Promise<AgentContextResolution> {
  return resolveAgentContext(request(businessId, venueId), client, hint);
}

function contextOf(resolution: AgentContextResolution): AgentContext {
  if (resolution.kind !== "resolved") throw new Error(`expected a context, got HTTP ${resolution.response.status}`);
  return resolution.context;
}

function statusOf(resolution: AgentContextResolution): number | "resolved" {
  return resolution.kind === "resolved" ? "resolved" : resolution.response.status;
}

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
    const context = contextOf(await resolveAs(await signIn("a1"), a, fixture.ids.venues.a1));
    expect(context.actor.userId).toBe(fixture.actors.a1.id.toLowerCase());
    expect(context.actor.memberId).toBe(actorIdOf("a1").toLowerCase());
    expect(context.actor.role).toBe("staff");
    expect(context.actor.capabilities).toEqual(expect.arrayContaining(["can_view_catalog", "can_receive"]));
    expect(context.actor.capabilities).not.toContain("view_cost");
    expect(context.limits.canSeeCost).toBe(false);
    expect(context.place).toEqual({ businessId: a, venueId: fixture.ids.venues.a1, timezone: "UTC" });
  }, 30_000);

  test("a reassigned account keeps the ledger actor but gets a new user id and cache key", async () => {
    const business = fixture.ids.businesses.a;
    const venue = fixture.ids.venues.a2;
    const a2Actor = actorIdOf("a2");
    const noGrantActor = actorIdOf("noGrant");
    const before = contextOf(await resolveAs(await signIn("a2"), business, venue));

    // Move a2's ledger actor to the noGrant Auth user (auth_user_id is UNIQUE,
    // so the noGrant actor lets go of it first).
    ownerSql(`
      update public.actors set auth_user_id = null where id = ${sqlLiteral(noGrantActor)};
      update public.actors set auth_user_id = ${sqlLiteral(fixture.actors.noGrant.id)} where id = ${sqlLiteral(a2Actor)};
    `);
    try {
      const after = contextOf(await resolveAs(await signIn("noGrant"), business, venue));
      expect(after.actor.memberId).toBe(before.actor.memberId);
      expect(after.actor.userId).toBe(fixture.actors.noGrant.id.toLowerCase());
      expect(after.actor.userId).not.toBe(before.actor.userId);
      expect(privateCacheKey(after, "stock")).not.toBe(privateCacheKey(before, "stock"));
      // The old account no longer maps to any actor.
      expect(statusOf(await resolveAs(await signIn("a2"), business, venue))).toBe(403);
    } finally {
      ownerSql(`
        update public.actors set auth_user_id = ${sqlLiteral(fixture.actors.a2.id)} where id = ${sqlLiteral(a2Actor)};
        update public.actors set auth_user_id = ${sqlLiteral(fixture.actors.noGrant.id)} where id = ${sqlLiteral(noGrantActor)};
      `);
    }
  }, 30_000);

  test("a disabled actor is denied", async () => {
    const actor = actorIdOf("a2");
    const client = await signIn("a2");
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
    const client = await signIn("b1");
    expect(statusOf(await resolveAs(client, b, fixture.ids.venues.b1))).toBe("resolved");
    ownerSql(`update public.tenants set archived_at = now() where id = ${sqlLiteral(b)};`);
    try {
      expect(statusOf(await resolveAs(client, b, fixture.ids.venues.b1))).toBe(403);
    } finally {
      ownerSql(`update public.tenants set archived_at = null where id = ${sqlLiteral(b)};`);
    }
  }, 30_000);

  test("overlapping grants: the venue grant speaks at its venue, the business grant elsewhere", async () => {
    const business = fixture.ids.businesses.a;
    const grantId = randomUUID();
    const a1Actor = actorIdOf("a1");
    ownerSql(`
      insert into public.scope_grants (
        id, actor_id, tenant_id, tenant_kind, scope_kind, venue_id, role_label,
        can_view_catalog, view_cost, can_count, granted_by_actor_id
      ) values (
        ${sqlLiteral(grantId)}, ${sqlLiteral(a1Actor)}, ${sqlLiteral(business)}, 'business', 'business_all', null, 'owner',
        true, true, true, ${sqlLiteral(actorIdOf("a1Cost"))}
      );
    `);
    try {
      const client = await signIn("a1");
      const atVenue = contextOf(await resolveAs(client, business, fixture.ids.venues.a1));
      expect(atVenue.actor.role).toBe("staff");
      expect(atVenue.actor.capabilities).toContain("can_receive");
      expect(atVenue.actor.capabilities).not.toContain("can_count");
      expect(atVenue.limits.canSeeCost).toBe(false);

      const elsewhere = contextOf(await resolveAs(client, business, fixture.ids.venues.a2));
      expect(elsewhere.actor.role).toBe("owner");
      expect(elsewhere.actor.capabilities).toEqual(expect.arrayContaining(["view_cost", "can_count"]));
      expect(elsewhere.actor.capabilities).not.toContain("can_receive");
      expect(elsewhere.limits.canSeeCost).toBe(true);
    } finally {
      ownerSql(`
        update public.scope_grants set revoked_at = now(), revoked_by_actor_id = ${sqlLiteral(actorIdOf("a1Cost"))}
        where id = ${sqlLiteral(grantId)} and revoked_at is null;
      `);
    }
  }, 30_000);

  test("wines and packages are visible only where they are approved", async () => {
    const business = fixture.ids.businesses.a;
    const { wineId, packageId } = fixture.ids.catalog;
    const entities: AgentEntity[] = [{ kind: "wine", id: wineId }, { kind: "package", id: packageId }];
    const a1 = await signIn("a1");
    const a2 = await signIn("a2");
    for (const entity of entities) {
      const here = contextOf(await resolveAs(a1, business, fixture.ids.venues.a1, { route: "/pilot", entity }));
      expect(here.screen.entity).toEqual({ kind: entity.kind, id: entity.id.toLowerCase() });
      const there = contextOf(await resolveAs(a2, business, fixture.ids.venues.a2, { route: "/pilot", entity }));
      expect(there.screen.entity).toBeUndefined();
    }
  }, 30_000);

  test("a delivery received at this venue is visible here and dropped in another venue", async () => {
    const seeded = await createPilotFreshFixture();
    try {
      const business = seeded.ids.businesses.a;
      const receiver = await signIn("a1Cost", seeded);
      const commit = await receiver.rpc("pilot_commit_receipt", {
        p_business_id: business,
        p_venue_id: seeded.ids.venues.a1,
        p_operation_key: randomUUID(),
        p_command: {
          version: 1, kind: "receive", source_ref: "agent context live", cost: null,
          approval_id: seeded.ids.catalog.approvalId, package_id: seeded.ids.catalog.packageId, package_count: "1",
        },
      });
      expect(commit.error).toBeNull();
      const receiptId = (commit.data as { receipt_id: string }).receipt_id;
      const entity: AgentEntity = { kind: "delivery", id: receiptId };
      const hint = { route: "/pilot/receiving", entity };

      const here = contextOf(await resolveAs(receiver, business, seeded.ids.venues.a1, hint));
      expect(here.screen.entity).toEqual({ kind: "delivery", id: receiptId.toLowerCase() });
      const there = contextOf(await resolveAs(await signIn("a2", seeded), business, seeded.ids.venues.a2, hint));
      expect(there.screen.entity).toBeUndefined();
    } finally {
      expect((await seeded.cleanup()).kind).toBe("retained");
    }
  }, 60_000);

  test("every entity kind's scoped query runs against the real schema, and an unknown id is dropped", async () => {
    const place = { businessId: fixture.ids.businesses.a, venueId: fixture.ids.venues.a1 };
    const client = await signIn("a1");
    for (const kind of AGENT_ENTITY_KINDS) {
      const entity: AgentEntity = { kind, id: randomUUID() };
      const { data, error } = await queryEntity(client, place, entity);
      expect({ kind, error }).toEqual({ kind, error: null });
      expect(data).toEqual([]);
      const context = contextOf(await resolveAs(client, place.businessId, place.venueId, { route: "/pilot", entity }));
      expect(context.screen.entity).toBeUndefined();
    }
  }, 30_000);

  test("a revoked grant is denied", async () => {
    const client = await signIn("revoked");
    expect(statusOf(await resolveAs(client, fixture.ids.businesses.a, fixture.ids.venues.a1))).toBe("resolved");
    await fixture.revoke("revoked");
    expect(statusOf(await resolveAs(client, fixture.ids.businesses.a, fixture.ids.venues.a1))).toBe(403);
  }, 30_000);
});

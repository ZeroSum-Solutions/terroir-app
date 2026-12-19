// @vitest-environment node
//
// Live Auth/PostgREST containment tests for the fresh candidate profile
// (terroir-rebuild-local after `pnpm db:bootstrap`, 58321/58322), gated behind
// RUN_PILOT_FRESH_LIVE_TESTS=1, which only `pnpm verify:phase <this file>`
// hands over together with its verification marker; live variables handed
// over any other way fail the file at load (scripts/local/live-verification.mjs).
// See ./pilot-fresh.ts for the authority/provisioning-path rationale.
//
// Each run derives a fresh runId (Date.now + random bytes, see
// createPilotFreshFixture) so concurrent/repeated runs never collide on
// identity, and afterAll below deletes every row and Auth user the run
// created — the suite is idempotent and self-cleaning rather than
// accumulating fresh-profile state across runs.
import { randomBytes, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  createPilotFreshFixture,
  type PilotFreshActorName,
  type PilotFreshFixture,
} from "./pilot-fresh";
import { liveRunRequested, loadFreshRuntimeEnv, ownerTargetFor } from "./pilot-fresh-env";
import { witnessDeleteSql, witnessFor, witnessInsertSql } from "./pilot-fresh-guarded";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "./pilot-fresh-sql";
import { checkPilotFreshWitnesses, removePilotFreshWitnesses } from "./pilot-fresh-witnesses";

let fixture: PilotFreshFixture;
const runPilotFreshLiveTests = liveRunRequested();

async function rows<T>(
  promise: PromiseLike<{ data: T[] | null; error: { code?: string } | null }>,
): Promise<T[]> {
  const { data, error } = await promise;
  expect(error).toBeNull();
  return data ?? [];
}

async function jwt(actor: PilotFreshActorName): Promise<SupabaseClient> {
  const signedIn = await fixture.createJwtClient(actor);
  expect(signedIn.accessToken.split(".").length).toBe(3);
  return signedIn.client;
}

describe.skipIf(!runPilotFreshLiveTests).sequential(
  "fresh-profile real Auth JWT and PostgREST containment",
  () => {
    beforeAll(async () => {
      fixture = await createPilotFreshFixture();
    }, 30_000);

    afterAll(async () => {
      // This suite never commits stock, so cleanup must remove everything and
      // verify the namespace is empty; a `retained` answer here is a defect.
      if (fixture) expect((await fixture.cleanup()).kind).toBe("removed");
    }, 30_000);

    test("signed-out requests cannot read the canonical scope tables", async () => {
      const publishable = fixture.createAnonymousClient();
      const actorsRes = await publishable.from("actors").select("*");
      const grantsRes = await publishable.from("scope_grants").select("*");
      const venuesRes = await publishable.from("venues").select("*");
      expect(actorsRes.error?.code).toBe("42501");
      expect(grantsRes.error?.code).toBe("42501");
      expect(venuesRes.error?.code).toBe("42501");
    });

    test("an exact-venue grant reads only its own scope", async () => {
      const a1 = await jwt("a1");
      const a1Venues = await rows(a1.from("venues").select("*"));
      expect(a1Venues).toHaveLength(1);
      expect(a1Venues[0].id).toBe(fixture.ids.venues.a1);

      const a1Businesses = await rows(a1.from("businesses").select("*"));
      expect(a1Businesses).toHaveLength(1);
      expect(a1Businesses[0].id).toBe(fixture.ids.businesses.a);

      // Direct table writes remain denied even for a valid JWT: 0152 grants
      // this role SELECT only.
      const write = await a1.from("venues").insert({
        business_id: fixture.ids.businesses.a,
        name: `Forbidden JWT write ${fixture.runId}`,
      });
      expect(write.error?.code).toBe("42501");
    });

    test("cost visibility is fixed to view_cost, not just can_view_catalog", async () => {
      const a1 = await jwt("a1");
      const a1Grants = await rows(a1.from("scope_grants").select("view_cost"));
      expect(a1Grants.every((row) => row.view_cost === false)).toBe(true);

      const a1Cost = await jwt("a1Cost");
      const a1CostGrants = await rows(a1Cost.from("scope_grants").select("view_cost"));
      expect(a1CostGrants.some((row) => row.view_cost === true)).toBe(true);
    });

    test("A2 and B1 cannot see A1's venue, and vice versa", async () => {
      const a2 = await jwt("a2");
      const a2Venues = await rows(a2.from("venues").select("id"));
      expect(a2Venues.map((row) => row.id)).toEqual([fixture.ids.venues.a2]);

      const b1 = await jwt("b1");
      const b1Venues = await rows(b1.from("venues").select("id"));
      expect(b1Venues.map((row) => row.id)).toEqual([fixture.ids.venues.b1]);

      const b1Businesses = await rows(b1.from("businesses").select("id"));
      expect(b1Businesses.map((row) => row.id)).toEqual([fixture.ids.businesses.b]);
    });

    test("an actor with no scope grant sees no tenant, business or venue", async () => {
      const noGrant = await jwt("noGrant");
      expect(await rows(noGrant.from("venues").select("*"))).toEqual([]);
      expect(await rows(noGrant.from("businesses").select("*"))).toEqual([]);
      expect(await rows(noGrant.from("tenants").select("*"))).toEqual([]);
      expect(await rows(noGrant.from("scope_grants").select("*"))).toEqual([]);
    });

    test("revocation takes effect for an already-issued JWT", async () => {
      const revoked = await jwt("revoked");
      expect(await rows(revoked.from("venues").select("*"))).toHaveLength(1);
      await fixture.revoke("revoked");
      expect(await rows(revoked.from("venues").select("*"))).toEqual([]);
      const grants = await rows(
        revoked.from("scope_grants").select("revoked_at"),
      );
      expect(grants.every((row) => row.revoked_at !== null)).toBe(true);
    });

    test("an owner statement bound to another cluster is refused by the database and changes nothing", () => {
      const target = ownerTargetFor(loadFreshRuntimeEnv());
      const venue = sqlLiteral(fixture.ids.venues.a1);
      const read = `select name from public.venues where id = ${venue}`;
      const [before] = runOwnerQuery(target, read);
      const elsewhere = { ...target, systemIdentifier: String(BigInt(target.systemIdentifier) + BigInt(1)) };
      expect(() => runOwnerSql(elsewhere, `update public.venues set name = 'moved' where id = ${venue};`))
        .toThrow(/CLUSTER_MISMATCH/);
      expect(() => runOwnerQuery(elsewhere, read)).toThrow(/CLUSTER_MISMATCH/);
      expect(runOwnerQuery(target, read)).toEqual([before]);
    });
  },
);

describe.skipIf(!runPilotFreshLiveTests).sequential("the agent's legacy strip (live)", () => {
  test("refuses provisioning when the agent belongs to another restaurant, and that restaurant survives", async () => {
    const target = ownerTargetFor(loadFreshRuntimeEnv());
    const other = randomUUID();
    const name = `Pilot Fresh strip probe ${other}`;
    const exists = () => runOwnerQuery(target, `select count(*) from public.restaurants where id = ${sqlLiteral(other)}`);
    let created: string[] = [];
    try {
      await expect(createPilotFreshFixture({
        beforeProvisioning: (actors) => {
          created = Object.values(actors).map((actor) => actor.id);
          // Another restaurant the agent signup belongs to besides its captured one.
          runOwnerSql(target, `insert into public.restaurants (id, name) values (${sqlLiteral(other)}, ${sqlLiteral(name)});
            insert into public.memberships (user_id, restaurant_id, role)
            values (${sqlLiteral(actors.agent.id)}, ${sqlLiteral(other)}, 'owner');`);
        },
      })).rejects.toThrow(/AGENT_UNEXPECTED_MEMBERSHIP/);
      // The strip deletes by the captured id and name only; the other restaurant is untouched.
      expect(exists()).toEqual(["1"]);
      // The failed setup rolled back: none of its Auth users is left.
      expect(created).toHaveLength(7);
      expect(runOwnerQuery(target, `select count(*) from auth.users where id in (${created.map(sqlLiteral).join(", ")})`)).toEqual(["0"]);
    } finally {
      runOwnerSql(target, `delete from public.restaurants where id = ${sqlLiteral(other)} and name = ${sqlLiteral(name)};`);
    }
    expect(exists()).toEqual(["0"]);
  }, 60_000);
});

describe.skipIf(!runPilotFreshLiveTests).sequential("a recorded witness left by a killed batch (live)", () => {
  test("is found by its token, removed with its restaurant, and confirmed gone", async () => {
    const target = ownerTargetFor(loadFreshRuntimeEnv());
    const token = randomBytes(12).toString("hex");
    const armed = witnessFor(token);
    const left = () => [
      ...runOwnerQuery(target, `select count(*) from auth.users where id = ${sqlLiteral(armed.userId)}::uuid`),
      ...runOwnerQuery(target, `select count(*) from public.restaurants where name = ${sqlLiteral(armed.name)}`),
    ];
    // What a batch killed after its witness was written leaves behind.
    runOwnerSql(target, witnessInsertSql(armed));
    try {
      expect(left()).toEqual(["1", "1"]);
      expect(await checkPilotFreshWitnesses([token])).toBe(1);
      expect(await removePilotFreshWitnesses([token])).toBe(1);
      expect(left()).toEqual(["0", "0"]);
      expect(await checkPilotFreshWitnesses([token])).toBe(0);
      expect(await removePilotFreshWitnesses([token])).toBe(0);
    } finally {
      runOwnerSql(target, witnessDeleteSql(armed));
    }
    expect(left()).toEqual(["0", "0"]);
  }, 60_000);
});

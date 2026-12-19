// @vitest-environment node
//
// Live proof that scope resolution survives the Data API row cap. One synthetic
// member gets more than 1,000 active catalog grants across synthetic businesses
// and venues, signs in through the normal client, and resolves a selected venue
// whose business, venue and grant ids sort last among the bulk rows. A raw
// unpaginated read of the same member's grants pins the 1,000-row cap this fix
// exists for, and a range past the end pins the empty page the reader ends on.
//
// Gated behind RUN_PILOT_FRESH_LIVE_TESTS=1 like pilot-fresh-live.test.ts; it
// needs the bootstrapped local stack and the FRESH_CANDIDATE_* variables
// documented in src/test/fixtures/pilot-fresh.ts. afterAll removes every row
// this file inserts, then runs the fixture's own cleanup.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { freshId, loadFreshRuntimeEnv } from "@/test/fixtures/pilot-fresh-env";
import { runOwnerSql, sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { resolvePilotScope } from "./scope-context";

const runLive = process.env.RUN_PILOT_FRESH_LIVE_TESTS === "1";
const BULK = 1100;
const CAP = 1000;

type Bulk = { businesses: string[]; venues: string[]; grants: string[] };

let fixture: PilotFreshFixture | undefined;
let bulk: Bulk | undefined;
let member: SupabaseClient;

const list = (ids: string[]) => ids.map(sqlLiteral).join(", ");
const pad = (n: number) => String(n).padStart(4, "0");

/** Ids sorted so index BULK - 1 is the last bulk business, venue and grant by id. */
function bulkIds(runId: string): Bulk {
  const make = (label: string) =>
    Array.from({ length: BULK }, (_, i) => freshId(runId, `bounds-${label}-${i}`)).sort();
  return { businesses: make("business"), venues: make("venue"), grants: make("grant") };
}

function insertSql(runId: string, ids: Bulk): string {
  const groupId = freshId(runId, "group");
  const a1 = freshId(runId, "actor-a1");
  const owner = freshId(runId, "actor-a1Cost");
  const rows = (render: (i: number) => string) =>
    Array.from({ length: BULK }, (_, i) => render(i)).join(",\n  ");
  return `
INSERT INTO public.tenants (id, kind, name) VALUES
  ${rows((i) => `(${sqlLiteral(ids.businesses[i])}, 'business', ${sqlLiteral(`Q Bounds Business ${pad(i)} ${runId}`)})`)};
INSERT INTO public.businesses (id, group_id) VALUES
  ${rows((i) => `(${sqlLiteral(ids.businesses[i])}, ${sqlLiteral(groupId)})`)};
INSERT INTO public.venues (id, business_id, name) VALUES
  ${rows((i) => `(${sqlLiteral(ids.venues[i])}, ${sqlLiteral(ids.businesses[i])}, ${sqlLiteral(`Q Bounds Venue ${pad(i)} ${runId}`)})`)};
INSERT INTO public.scope_grants (
  id, actor_id, tenant_id, tenant_kind, scope_kind, venue_id, role_label,
  can_view_catalog, view_cost, can_receive, can_correct, enter_cost, granted_by_actor_id
) VALUES
  ${rows((i) => `(${sqlLiteral(ids.grants[i])}, ${sqlLiteral(a1)}, ${sqlLiteral(ids.businesses[i])}, 'business', 'venue', ${sqlLiteral(ids.venues[i])}, 'staff', true, false, false, false, false, ${sqlLiteral(owner)})`)};
`.trim();
}

function deleteSql(ids: Bulk): string {
  return `
DELETE FROM public.scope_grants WHERE id IN (${list(ids.grants)});
DELETE FROM public.venues WHERE id IN (${list(ids.venues)});
DELETE FROM public.businesses WHERE id IN (${list(ids.businesses)});
DELETE FROM public.tenants WHERE id IN (${list(ids.businesses)});
`.trim();
}

function request(businessId: string, venueId: string) {
  return new Request(`http://localhost/api/pilot/catalog?businessId=${businessId}&venueId=${venueId}`);
}

describe.skipIf(!runLive)("scope resolution past the Data API row cap (live)", () => {
  beforeAll(async () => {
    fixture = await createPilotFreshFixture();
    const runtime = loadFreshRuntimeEnv();
    const ids = bulkIds(fixture.runId);
    runOwnerSql(runtime.dbUrl, runtime.dbOwnerRole, insertSql(fixture.runId, ids));
    bulk = ids;
    member = createClient(runtime.apiUrl, runtime.publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await member.auth.signInWithPassword({
      email: fixture.actors.a1.email, password: fixture.actors.a1.password,
    });
    if (error) throw new Error("Live sign-in failed; details redacted.");
  }, 120_000);

  afterAll(async () => {
    if (!fixture) return;
    try {
      if (bulk) {
        const runtime = loadFreshRuntimeEnv();
        runOwnerSql(runtime.dbUrl, runtime.dbOwnerRole, deleteSql(bulk));
      }
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  test("an unpaginated read of the member's grants is cut at exactly 1,000 rows", async () => {
    const { data, error } = await member.from("scope_grants").select("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(CAP);
  });

  test("a range past the last row returns an empty page, not an error", async () => {
    const { data, error } = await member.from("scope_grants").select("id").order("id").range(5000, 5499);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  test("the selected venue whose grant sorts last resolves, in lowercase and in uppercase", async () => {
    const ids = bulk!;
    const business = ids.businesses[BULK - 1];
    const venue = ids.venues[BULK - 1];
    const expected = {
      kind: "resolved",
      actorUserId: fixture!.actors.a1.id,
      actorId: freshId(fixture!.runId, "actor-a1"),
      context: {
        businessId: business, businessName: `Q Bounds Business ${pad(BULK - 1)} ${fixture!.runId}`,
        venueId: venue, venueName: `Q Bounds Venue ${pad(BULK - 1)} ${fixture!.runId}`, role: "staff",
      },
    };
    expect(await resolvePilotScope(request(business, venue), member)).toStrictEqual(expected);
    expect(await resolvePilotScope(request(business.toUpperCase(), venue.toUpperCase()), member))
      .toStrictEqual(expected);
  });

  test("without a selection every context is offered, past the cap", async () => {
    const result = await resolvePilotScope(new Request("http://localhost/api/pilot/catalog"), member);
    if (result.kind !== "response") throw new Error("expected a context choice");
    expect(result.response.status).toBe(409);
    // The bulk venues plus the fixture's own A1 grant for this member.
    expect(result.contexts).toHaveLength(BULK + 1);
  });
});

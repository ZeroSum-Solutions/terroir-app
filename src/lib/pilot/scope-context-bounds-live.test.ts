// @vitest-environment node
//
// Live proof that scope resolution survives the Data API row cap. One synthetic
// member gets more than 1,000 active catalog grants across synthetic businesses
// and venues, signs in through the normal client, and resolves a selected venue
// whose business, venue and grant ids sort last among the bulk rows, and a venue
// whose grant an unordered read left out. Raw reads of the same member's grants pin
// the 1,000-row cap this fix exists for: an unordered read leaves some visible grant
// out (which one is not fixed: Postgres gives no row order without ORDER BY), an
// id-ordered read leaves out the selected grant, and an exact count under row level
// security counts past the cap.
//
// Runs only inside a verified run (pnpm verify:phase) with RUN_PILOT_FRESH_LIVE_TESTS=1,
// like pilot-fresh-live.test.ts; see src/test/fixtures/pilot-fresh.ts. afterAll removes every row
// this file inserts, runs the fixture's own cleanup, and then counts what is
// left of this run, signup restaurants and reason codes included: nothing may be.
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";

import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { freshId, liveRunRequested, loadFreshRuntimeEnv, ownerTargetFor } from "@/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { resolvePilotScope, type PilotContext } from "./scope-context";
import { readAllPages, SCOPE_PAGE_SIZE } from "./scope-context-read";

const runLive = liveRunRequested();
const BULK = 1100;
const CAP = 1000;

type Bulk = { businesses: string[]; venues: string[]; grants: string[] };

let fixture: PilotFreshFixture | undefined;
let bulk: Bulk | undefined;
let member: SupabaseClient;
/** The restaurants this run's signups were given, read before cleanup could remove them. */
let signupRestaurants: string[] = [];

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

/** Counts, per table, the rows of this run that are left. Counts only: no row data. */
function residualCounts(run: PilotFreshFixture, ids: Bulk | undefined): Record<string, number> {
  const runtime = loadFreshRuntimeEnv();
  const userIds = list(Object.values(run.actors).map((actor) => actor.id));
  const actorRowIds = list(Object.keys(run.actors).map((name) => freshId(run.runId, `actor-${name}`)));
  const businessIds = list([...(ids?.businesses ?? []), run.ids.businesses.a, run.ids.businesses.b]);
  const venueIds = list([...(ids?.venues ?? []), run.ids.venues.a1, run.ids.venues.a2, run.ids.venues.b1]);
  const restaurants = signupRestaurants.length > 0 ? list(signupRestaurants) : "NULL";
  const names = list(Object.keys(run.actors).map((name) => `Pilot Fresh ${run.runId} ${name}`));
  const counts: [string, string][] = [
    ["scope_grants", `SELECT count(*) FROM public.scope_grants WHERE actor_id IN (${actorRowIds})${ids ? ` OR id IN (${list(ids.grants)})` : ""}`],
    ["venues", `SELECT count(*) FROM public.venues WHERE id IN (${venueIds})`],
    ["businesses", `SELECT count(*) FROM public.businesses WHERE id IN (${businessIds})`],
    ["tenants", `SELECT count(*) FROM public.tenants WHERE id IN (${businessIds})`],
    ["actors", `SELECT count(*) FROM public.actors WHERE id IN (${actorRowIds})`],
    ["auth.users", `SELECT count(*) FROM auth.users WHERE id IN (${userIds})`],
    ["memberships", `SELECT count(*) FROM public.memberships WHERE user_id IN (${userIds})`],
    ["restaurants", `SELECT count(*) FROM public.restaurants WHERE id IN (${restaurants}) OR name IN (${names})`],
    ["reason_codes", `SELECT count(*) FROM public.reason_codes WHERE restaurant_id IN (${restaurants})`],
  ];
  const sql = counts.map(([name, query]) => `SELECT ${sqlLiteral(name)} || '=' || (${query})`).join("\nUNION ALL\n");
  return Object.fromEntries(runOwnerQuery(ownerTargetFor(runtime), sql).map((line) => {
    const [name, n] = line.split("=");
    return [name, Number(n)];
  }));
}

/** Every grant id the member can see, read in id-ordered pages past the cap. */
async function visibleGrantIds(): Promise<Set<string>> {
  const read = await readAllPages(async (from, to, countRows) => {
    const query = countRows
      ? member.from("scope_grants").select("id", { count: "exact" })
      : member.from("scope_grants").select("id");
    return query.order("id").range(from, to);
  }, z.object({ id: z.string() }));
  if (!read.ok) throw new Error("the paged read of the member's grants failed");
  const ids = new Set(read.rows.map((row) => row.id));
  // The bulk grants and the fixture's own A1 grant, each once.
  expect(ids.size).toBe(BULK + 1);
  expect(bulk!.grants.every((id) => ids.has(id))).toBe(true);
  return ids;
}

function request(businessId: string, venueId: string) {
  return new Request(`http://localhost/api/pilot/catalog?businessId=${businessId}&venueId=${venueId}`);
}

describe.skipIf(!runLive)("scope resolution past the Data API row cap (live)", () => {
  beforeAll(async () => {
    fixture = await createPilotFreshFixture();
    const runtime = loadFreshRuntimeEnv();
    // Read before anything can remove them, so the residual check does not rely on
    // the cleanup's own capture. The agent's restaurant is already gone (provisioning).
    signupRestaurants = runOwnerQuery(ownerTargetFor(runtime),
      `SELECT restaurant_id FROM public.memberships WHERE user_id IN (${list(Object.values(fixture.actors).map((actor) => actor.id))}) ORDER BY 1`);
    const ids = bulkIds(fixture.runId);
    runOwnerSql(ownerTargetFor(runtime), insertSql(fixture.runId, ids));
    bulk = ids;
    // The fixture's own client: every request goes through the verified transport.
    member = (await fixture.createJwtClient("a1")).client;
  }, 120_000);

  afterAll(async () => {
    if (!fixture) return;
    try {
      if (bulk) {
        const runtime = loadFreshRuntimeEnv();
        runOwnerSql(ownerTargetFor(runtime), deleteSql(bulk));
      }
    } finally {
      expect((await fixture.cleanup()).kind).toBe("removed");
    }
    // Six signups keep their restaurant until cleanup; seven reason codes each.
    expect(signupRestaurants).toHaveLength(6);
    const left = residualCounts(fixture, bulk);
    expect(Object.keys(left)).toHaveLength(9);
    expect(left).toEqual(Object.fromEntries(Object.keys(left).map((name) => [name, 0])));
  }, 120_000);

  test("the signups' restaurants and reason codes exist before cleanup", () => {
    const runtime = loadFreshRuntimeEnv();
    const [codes] = runOwnerQuery(ownerTargetFor(runtime),
      `SELECT count(*) FROM public.reason_codes WHERE restaurant_id IN (${list(signupRestaurants)})`);
    expect(signupRestaurants).toHaveLength(6);
    expect(Number(codes)).toBe(6 * 7);
  });

  test("an unpaged read is cut at 1,000 rows: unordered it leaves some visible grant out, by id it leaves the selected grant out", async () => {
    const target = bulk!.grants[BULK - 1];
    const visible = await visibleGrantIds();
    const unordered = await member.from("scope_grants").select("id");
    const ordered = await member.from("scope_grants").select("id").order("id");
    expect(unordered.error).toBeNull();
    expect(ordered.error).toBeNull();
    expect(unordered.data).toHaveLength(CAP);
    expect(ordered.data).toHaveLength(CAP);
    // No ORDER BY: which rows come back is not fixed, so assert only what holds in any
    // order. Every row is a distinct grant the member can see, and the rest are missing.
    const returned = new Set(unordered.data!.map((row) => row.id));
    expect(returned.size).toBe(CAP);
    expect([...returned].every((id) => visible.has(id))).toBe(true);
    expect([...visible].filter((id) => !returned.has(id))).toHaveLength(BULK + 1 - CAP);
    // The fixture's own grant may be among the missing ones, so at least BULK - CAP bulk grants are.
    expect(bulk!.grants.filter((id) => !returned.has(id)).length).toBeGreaterThanOrEqual(BULK - CAP);
    expect(ordered.data!.map((row) => row.id)).not.toContain(target);
    // Id order: every row returned sorts before the target, so it really is past the cap.
    expect(ordered.data!.every((row) => row.id < target)).toBe(true);
  });

  test("an exact count under row level security counts past the cap and equals the rows a paged read collects", async () => {
    const unpaged = await member.from("scope_grants").select("id", { count: "exact" });
    expect(unpaged.error).toBeNull();
    expect(unpaged.data).toHaveLength(CAP);
    expect(unpaged.count).toBe(BULK + 1);

    const counts: (number | null | undefined)[] = [];
    const read = await readAllPages(async (from, to, countRows) => {
      const query = countRows
        ? member.from("scope_grants").select("id", { count: "exact" })
        : member.from("scope_grants").select("id");
      const page = await query.order("id").range(from, to);
      counts.push(page.count);
      return page;
    }, z.object({ id: z.string() }));
    expect(read.ok).toBe(true);
    expect(read.ok && read.rows).toHaveLength(BULK + 1);
    // The first request carries the count; the later ones do not ask for it.
    expect(counts[0]).toBe(BULK + 1);
    expect(counts.slice(1).every((count) => count === null)).toBe(true);
    expect(counts).toHaveLength(Math.ceil((BULK + 1) / SCOPE_PAGE_SIZE));
  });

  test("a range past the last row returns an empty page, not an error", async () => {
    const { data, error } = await member.from("scope_grants").select("id").order("id").range(5000, 5499);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  test("a member with no grant gets 403, not 503: an exact count over no rows is not an error", async () => {
    const nobody = (await fixture!.createJwtClient("noGrant")).client;
    const result = await resolvePilotScope(new Request("http://localhost/api/pilot/catalog"), nobody);
    expect(result.kind === "response" ? result.response.status : 200).toBe(403);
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

  test("a selected venue whose grant an unordered read left out resolves", async () => {
    const ids = bulk!;
    const unordered = await member.from("scope_grants").select("id");
    expect(unordered.error).toBeNull();
    expect(unordered.data).toHaveLength(CAP);
    const returned = new Set(unordered.data!.map((row) => row.id));
    // Prefer a grant other than the last one, which the test above already resolves.
    const missing = ids.grants.map((id, i) => ({ id, i })).filter(({ id }) => !returned.has(id));
    expect(missing.length).toBeGreaterThanOrEqual(BULK - CAP);
    const { i } = missing.find((grant) => grant.i !== BULK - 1) ?? missing[0];
    const expected = {
      kind: "resolved",
      actorUserId: fixture!.actors.a1.id,
      actorId: freshId(fixture!.runId, "actor-a1"),
      context: {
        businessId: ids.businesses[i], businessName: `Q Bounds Business ${pad(i)} ${fixture!.runId}`,
        venueId: ids.venues[i], venueName: `Q Bounds Venue ${pad(i)} ${fixture!.runId}`, role: "staff",
      },
    };
    expect(await resolvePilotScope(request(ids.businesses[i], ids.venues[i]), member)).toStrictEqual(expected);
  });

  test("without a selection every context is offered past the cap, each one, in the documented order", async () => {
    const run = fixture!;
    const ids = bulk!;
    // Business name, then venue name: every "Q Bounds" pair in number order, then
    // the fixture's own A1 grant for this member ("Q Fresh ...").
    const expected: PilotContext[] = [
      ...Array.from({ length: BULK }, (_, i) => ({
        businessId: ids.businesses[i], businessName: `Q Bounds Business ${pad(i)} ${run.runId}`,
        venueId: ids.venues[i], venueName: `Q Bounds Venue ${pad(i)} ${run.runId}`, role: "staff" as const,
      })),
      {
        businessId: run.ids.businesses.a, businessName: `Q Fresh Business A ${run.runId}`,
        venueId: run.ids.venues.a1, venueName: `Q Fresh Venue A1 ${run.runId}`, role: "staff",
      },
    ];
    const result = await resolvePilotScope(new Request("http://localhost/api/pilot/catalog"), member);
    if (result.kind !== "response") throw new Error("expected a context choice");
    expect(result.response.status).toBe(409);
    expect(result.contexts).toStrictEqual(expected);
    const body = await result.response.json() as { contexts: PilotContext[] };
    expect(body.contexts).toStrictEqual(expected);
  });
});

// @vitest-environment node
//
// Live checks for restaurant onboarding (migration 0175) through the real PostgREST, Auth and row-level
// security, with ordinary signed-in clients only: a restaurant created by an account with no grants,
// a concurrent double submit with one request key, the workspace and receiving catalogue it unlocks,
// owner-only refusals for the wrong user, another business and a venue-scoped "owner" label, a disabled
// actor, an account with no actor, concurrent venue writes, team access given, changed and removed, and two owners
// removing each other at the same moment (one owner always remains).
//
// NOT HERE: a REPEATABLE READ caller and a stock write holding the owner's actor row. PostgREST always runs
// READ COMMITTED, and the owner SQL helper runs one guarded transaction at a time, so neither can be staged from this
// file. The SQL suite checks the source shape of both; the review drills ran them against the local stack.
// The SQL suite supabase/tests/restaurant_onboarding.test.sql covers the remaining refusals, the
// last-owner rule and the role map row by row.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header).
// With no live variables the suite is skipped, and a skip is not a pass.
//
// CLEANUP: nothing here commits stock. Every business, venue, room, grant, catalogue row, approval, setup
// request and actor this file makes is deleted in the owner session before the fixture's own cleanup,
// which must then report "removed". Deliberate changes to fixture rows (a disabled actor, a moved account)
// are journaled and undone by the agent live helper.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { disableActor, moveAccount, ownerQuery, ownerSql, runLive, signIn } from "@/adapters/agents/context/live.test-helper";
import { readApprovedCatalog } from "@/adapters/pilot/receiving-catalog";
import { resolvePilotScope } from "@/lib/pilot/scope-context";
import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import {
  addVenue, addWines, createRestaurant, readSetupStatus, readTeam, revokeTeamAccess, SetupRefusal, setTeamAccess, updateVenue,
} from "./onboarding";

let fixture: PilotFreshFixture;
const businesses: string[] = [];

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof SetupRefusal) return error.code;
    throw error;
  }
  throw new Error("expected a refusal");
}

/** Removes every row this file's setup calls made, children first, then checks none is left. */
function removeSetupRows(): void {
  if (businesses.length === 0) return;
  const ids = businesses.map((id) => `${sqlLiteral(id)}::uuid`).join(", ");
  const sources = businesses.map((id) => `source_id like ${sqlLiteral(`${id}:%`)}`).join(" or ");
  const groups = ownerQuery(`select group_id from public.businesses where id in (${ids})`).map((id) => `${sqlLiteral(id)}::uuid`).join(", ") || "null";
  ownerSql(`
    delete from public.pilot_setup_requests where business_id in (${ids});
    delete from public.scope_grants where tenant_id in (${ids});
    delete from public.pilot_catalog_approvals where business_id in (${ids});
    delete from public.pilot_packages where source_system = 'owner_entry' and (${sources});
    delete from public.pilot_releases where source_system = 'owner_entry' and (${sources});
    delete from public.pilot_wines where source_system = 'owner_entry' and (${sources});
    delete from public.pilot_producers where source_system = 'owner_entry' and (${sources});
    delete from public.custody_locations where tenant_id in (${ids}) and parent_location_id is not null;
    delete from public.custody_locations where tenant_id in (${ids});
    delete from public.venues where business_id in (${ids});
    delete from public.businesses where id in (${ids});
    delete from public.tenants where id in (${ids});
    delete from public.operating_groups where id in (${groups});
  `);
  const [left] = ownerQuery(`select (select count(*) from public.tenants where id in (${ids}))
    + (select count(*) from public.scope_grants where tenant_id in (${ids}))
    + (select count(*) from public.pilot_catalog_approvals where business_id in (${ids}))
    + (select count(*) from public.custody_locations where tenant_id in (${ids}))
    + (select count(*) from public.pilot_producers where source_system = 'owner_entry' and (${sources}))`);
  expect(left).toBe("0");
  businesses.length = 0;
}

const name = (label: string) => `Setup ${fixture.runId} ${label}`;

describe.skipIf(!runLive).sequential("restaurant onboarding against the live schema, RLS and Auth", () => {
  beforeAll(async () => {
    fixture = await createPilotFreshFixture();
  }, 30_000);

  afterAll(async () => {
    if (!fixture) return;
    let setupRowsError: unknown;
    try { removeSetupRows(); } catch (error) { setupRowsError = error; }
    // The fixture's own cleanup runs either way; it refuses while any setup row still points at its actors.
    expect((await fixture.cleanup()).kind).toBe("removed");
    if (setupRowsError) throw setupRowsError;
  }, 60_000);

  test("an account with no grants creates one restaurant; a concurrent double submit makes one", async () => {
    const owner = await signIn(fixture, "noGrant");
    expect(await readSetupStatus(owner)).toEqual({ version: 1, actor: "active", owned: [], otherAccess: false });
    const input = { requestKey: randomUUID(), businessName: name("Bistro"), venueName: "Dining room", places: ["Cellar", "Bar fridge"] };
    const [first, second] = await Promise.all([createRestaurant(owner, input), createRestaurant(owner, input)]);
    businesses.push(first.businessId);
    expect(second.businessId).toBe(first.businessId);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(ownerQuery(`select count(*) from public.scope_grants where tenant_id = ${sqlLiteral(first.businessId)} and revoked_at is null`)).toEqual(["1"]);
    expect(await refusal(createRestaurant(owner, { ...input, requestKey: randomUUID(), businessName: name("Second") }))).toBe("SETUP_ALREADY_OWNS");
    expect(await refusal(createRestaurant(owner, { ...input, businessName: name("Changed") }))).toBe("SETUP_KEY_CONFLICT");
    const status = await readSetupStatus(owner);
    expect(status.owned).toEqual([{ businessId: first.businessId, businessName: name("Bistro"), venues: [
      { venueId: first.venueId, venueName: "Dining room", places: ["Bar fridge", "Cellar"], listedWines: 0 },
    ] }]);
  }, 60_000);

  test("the new owner gets a receiving workspace, and a listed wine reaches the receiving catalogue", async () => {
    const owner = await signIn(fixture, "noGrant");
    const [business] = (await readSetupStatus(owner)).owned;
    const venue = business.venues[0];
    const scope = await resolvePilotScope(new Request(`http://localhost/api/pilot/receiving?businessId=${business.businessId}&venueId=${venue.venueId}`), owner);
    expect(scope.kind).toBe("resolved");
    const line = { producer: name("Domaine"), wine: "Village Rouge", vintageKind: "year" as const, vintageYear: 2020, volumeMl: 750 };
    const requestKey = randomUUID();
    const [added, again] = await Promise.all([
      addWines(owner, { requestKey, businessId: business.businessId, venueId: venue.venueId, wines: [line, { ...line, volumeMl: 1500 }] }),
      addWines(owner, { requestKey, businessId: business.businessId, venueId: venue.venueId, wines: [line, { ...line, volumeMl: 1500 }] }),
    ]);
    expect(again.wines.map((wine) => wine.approvalId)).toEqual(added.wines.map((wine) => wine.approvalId));
    expect(added.added + again.added).toBeGreaterThanOrEqual(2);
    const listed = await addWines(owner, { requestKey: randomUUID(), businessId: business.businessId, venueId: venue.venueId, wines: [line] });
    expect(listed).toMatchObject({ added: 0, alreadyListed: 1, listedAgain: 0, replayed: false });
    const catalogue = await readApprovedCatalog(owner, { businessId: business.businessId, venueId: venue.venueId });
    expect(catalogue.map((row) => row.packageId).sort()).toEqual(added.wines.map((wine) => wine.packageId).sort());
  }, 60_000);

  test("the wrong user, another business and a venue-scoped owner label are refused", async () => {
    const owner = await signIn(fixture, "noGrant");
    const [business] = (await readSetupStatus(owner)).owned;
    const staff = await signIn(fixture, "a1");
    expect(await refusal(addVenue(staff, { requestKey: randomUUID(), businessId: business.businessId, venueName: "Not yours", places: [] }))).toBe("SETUP_NOT_OWNER");
    expect(await refusal(readTeam(staff, business.businessId))).toBe("SETUP_NOT_OWNER");
    // b1 holds a venue grant labelled "owner" in business B: only a business-wide grant makes an owner.
    const labelled = await signIn(fixture, "b1");
    expect(await refusal(readTeam(labelled, fixture.ids.businesses.b))).toBe("SETUP_NOT_OWNER");
    // The new owner has no say over business A, and cannot point a venue of A at its own business.
    expect(await refusal(readTeam(owner, fixture.ids.businesses.a))).toBe("SETUP_NOT_OWNER");
    expect(await refusal(updateVenue(owner, { businessId: business.businessId, venueId: fixture.ids.venues.a1, venueName: "Taken over", places: [] }))).toBe("SETUP_NOT_OWNER");
    expect(ownerQuery(`select name from public.venues where id = ${sqlLiteral(fixture.ids.venues.a1)}`)).not.toEqual(["Taken over"]);
  }, 60_000);

  test("concurrent venue writes serialize: one name wins and a duplicate name is refused", async () => {
    const owner = await signIn(fixture, "noGrant");
    const [business] = (await readSetupStatus(owner)).owned;
    const venue = business.venues[0];
    const [left, right] = await Promise.all([
      updateVenue(owner, { businessId: business.businessId, venueId: venue.venueId, venueName: "Main room", places: ["Back store"] }),
      updateVenue(owner, { businessId: business.businessId, venueId: venue.venueId, venueName: "Front room", places: [] }),
    ]);
    const [finalName] = ownerQuery(`select name from public.venues where id = ${sqlLiteral(venue.venueId)}`);
    expect([left.venueName, right.venueName]).toContain(finalName);
    const outcomes = await Promise.allSettled([
      addVenue(owner, { requestKey: randomUUID(), businessId: business.businessId, venueName: "Terrace", places: [] }),
      addVenue(owner, { requestKey: randomUUID(), businessId: business.businessId, venueName: "TERRACE", places: [] }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const refused = outcomes.find((outcome) => outcome.status === "rejected");
    expect(refused?.status === "rejected" && refused.reason instanceof SetupRefusal ? refused.reason.code : null).toBe("SETUP_VENUE_NAME_TAKEN");
    expect(ownerQuery(`select count(*) from public.venues where business_id = ${sqlLiteral(business.businessId)}`)).toEqual(["2"]);
  }, 60_000);

  test("team access is given by email, changed, refused for yourself and removed", async () => {
    const owner = await signIn(fixture, "noGrant");
    const [business] = (await readSetupStatus(owner)).owned;
    const venueId = business.venues[0].venueId;
    const given = await setTeamAccess(owner, { businessId: business.businessId, venueId, email: fixture.actors.a2.email.toUpperCase(), role: "server" });
    expect(given.outcome).toBe("granted");
    const member = await signIn(fixture, "a2");
    expect((await readSetupStatus(member)).otherAccess).toBe(true);
    const changed = await setTeamAccess(owner, { businessId: business.businessId, venueId, email: fixture.actors.a2.email, role: "receiver" });
    expect(changed.outcome).toBe("changed");
    expect(await refusal(setTeamAccess(owner, { businessId: business.businessId, venueId: null, email: fixture.actors.noGrant.email, role: "owner" }))).toBe("TEAM_SELF");
    expect(await refusal(setTeamAccess(owner, { businessId: business.businessId, venueId, email: `nobody-${fixture.runId}@example.invalid`, role: "server" }))).toBe("TEAM_ACCOUNT_UNAVAILABLE");
    expect(await refusal(setTeamAccess(owner, { businessId: business.businessId, venueId: fixture.ids.venues.a1, email: fixture.actors.a2.email, role: "server" }))).toBe("SETUP_NOT_OWNER");
    const team = await readTeam(owner, business.businessId);
    expect(team.members.map((row) => [row.email?.toLowerCase(), row.role, row.self])).toEqual(expect.arrayContaining([
      [fixture.actors.noGrant.email.toLowerCase(), "owner", true],
      [fixture.actors.a2.email.toLowerCase(), "receiver", false],
    ]));
    const grantId = team.members.find((row) => !row.self)!.grantId;
    expect((await revokeTeamAccess(owner, { businessId: business.businessId, grantId })).outcome).toBe("revoked");
    expect((await revokeTeamAccess(owner, { businessId: business.businessId, grantId })).outcome).toBe("unchanged");
    expect(await refusal(revokeTeamAccess(member, { businessId: business.businessId, grantId }))).toBe("SETUP_NOT_OWNER");
  }, 60_000);

  test("two owners removing each other at once always leave one owner", async () => {
    const first = await signIn(fixture, "noGrant");
    const [business] = (await readSetupStatus(first)).owned;
    const second = await signIn(fixture, "a2");
    const ownerGrantOf = async (client: typeof first, email: string) =>
      (await readTeam(client, business.businessId)).members.find((row) => row.role === "owner" && row.email?.toLowerCase() === email.toLowerCase())!.grantId;
    const liveOwners = () => ownerQuery(`select count(*) from public.scope_grants where tenant_id = ${sqlLiteral(business.businessId)}
      and scope_kind = 'business_all' and role_label = 'owner' and revoked_at is null`);
    for (let round = 0; round < 3; round += 1) {
      await setTeamAccess(first, { businessId: business.businessId, venueId: null, email: fixture.actors.a2.email, role: "owner" });
      expect(liveOwners()).toEqual(["2"]);
      const firstGrant = await ownerGrantOf(first, fixture.actors.noGrant.email);
      const secondGrant = await ownerGrantOf(first, fixture.actors.a2.email);
      const outcomes = await Promise.allSettled([
        revokeTeamAccess(first, { businessId: business.businessId, grantId: secondGrant }),
        revokeTeamAccess(second, { businessId: business.businessId, grantId: firstGrant }),
      ]);
      expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
      const lost = outcomes.find((outcome) => outcome.status === "rejected");
      const code = lost?.status === "rejected" && lost.reason instanceof SetupRefusal ? lost.reason.code : String(lost?.status === "rejected" && lost.reason);
      expect(["SETUP_NOT_OWNER", "TEAM_LAST_OWNER"]).toContain(code);
      expect(liveOwners()).toEqual(["1"]);
      // Put the first account back as the only owner for the tests after this one.
      if (outcomes[1].status === "fulfilled") {
        await setTeamAccess(second, { businessId: business.businessId, venueId: null, email: fixture.actors.noGrant.email, role: "owner" });
        await revokeTeamAccess(first, { businessId: business.businessId, grantId: secondGrant });
      }
      expect((await readSetupStatus(first)).owned.map((row) => row.businessId)).toEqual([business.businessId]);
    }
    expect(liveOwners()).toEqual(["1"]);
  }, 120_000);

  test("a disabled owner is refused everything but reading its own status", async () => {
    const restore = disableActor(fixture, "noGrant");
    try {
      const owner = await signIn(fixture, "noGrant");
      expect((await readSetupStatus(owner)).actor).toBe("disabled");
      const businessId = ownerQuery(`select tenant_id from public.scope_grants g join public.actors a on a.id = g.actor_id
        where a.id = (select id from public.actors where auth_user_id = ${sqlLiteral(fixture.actors.noGrant.id)}) and g.scope_kind = 'business_all' and g.revoked_at is null`)[0];
      expect(await refusal(addVenue(owner, { requestKey: randomUUID(), businessId, venueName: "Closed", places: [] }))).toBe("SETUP_ACTOR_DISABLED");
      expect(await refusal(readTeam(owner, businessId))).toBe("SETUP_ACTOR_DISABLED");
    } finally {
      restore();
    }
  }, 60_000);

  test("an account with no actor reads as new, owns nothing and is refused owner work", async () => {
    // Binding the agent account to the revoked actor leaves the revoked account with no actor.
    const restore = moveAccount(fixture, { account: "agent", toActorOf: "revoked" });
    try {
      const orphan = await signIn(fixture, "revoked");
      expect(await readSetupStatus(orphan)).toEqual({ version: 1, actor: "none", owned: [], otherAccess: false });
      expect(await refusal(readTeam(orphan, fixture.ids.businesses.a))).toBe("SETUP_DENIED");
      expect(ownerQuery(`select count(*) from public.actors where auth_user_id = ${sqlLiteral(fixture.actors.revoked.id)}`)).toEqual(["0"]);
    } finally {
      restore();
    }
  }, 60_000);
});

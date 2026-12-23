// @vitest-environment node
//
// Live checks for the wine list (migrations 0180 and 0184) through the real PostgREST, Auth and row-level security, with
// ordinary signed-in clients: two owners removing a wine at the same moment leave one withdrawal, one request key sent twice is one
// change, a removed wine leaves the receiving catalogue and a put-back one returns.
//
// NOT HERE: replacements and prices. Their rows are immutable, so this suite could not clean up after itself. The SQL
// suites cover them inside one rolled-back transaction, and wine-prices-live.test.ts keeps its rows.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`. Without live variables the suite is skipped, and a
// skip is not a pass.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ownerQuery, ownerSql, runLive, signIn } from "@/adapters/agents/context/live.test-helper";
import { readApprovedCatalog } from "@/adapters/pilot/receiving-catalog";
import { addWines, createRestaurant, setTeamAccess } from "@/adapters/pilot/setup/onboarding";
import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";
import { ListRefusal } from "./rpc";
import { changeWineList, readWineList, type VenueRef } from "./wine-list";

let fixture: PilotFreshFixture;
let venue: VenueRef | null = null;

function removeRows(): void {
  if (!venue) return;
  const business = `${sqlLiteral(venue.businessId)}::uuid`, source = `source_system = 'owner_entry' and source_id like ${sqlLiteral(`${venue.businessId}:%`)}`;
  const [group] = ownerQuery(`select group_id from public.businesses where id = ${business}`);
  ownerSql(`
    delete from public.pilot_list_requests where business_id = ${business};
    delete from public.pilot_setup_requests where business_id = ${business};
    delete from public.scope_grants where tenant_id = ${business};
    delete from public.pilot_catalog_approvals where business_id = ${business};
    delete from public.pilot_packages where ${source};
    delete from public.pilot_releases where ${source};
    delete from public.pilot_wines where ${source};
    delete from public.pilot_producers where ${source};
    delete from public.custody_locations where tenant_id = ${business} and parent_location_id is not null;
    delete from public.custody_locations where tenant_id = ${business};
    delete from public.venues where business_id = ${business};
    delete from public.businesses where id = ${business};
    delete from public.tenants where id = ${business};
    delete from public.operating_groups where id = ${sqlLiteral(group)}::uuid;
  `);
  expect(ownerQuery(`select (select count(*) from public.tenants where id = ${business}) + (select count(*) from public.pilot_catalog_approvals where business_id = ${business})
    + (select count(*) from public.pilot_producers where ${source})`)).toEqual(["0"]);
  venue = null;
}

describe.skipIf(!runLive).sequential("the wine list against the live schema, RLS and Auth", () => {
  beforeAll(async () => { fixture = await createPilotFreshFixture(); }, 30_000);
  afterAll(async () => {
    if (!fixture) return;
    let failed: unknown;
    try { removeRows(); } catch (error) { failed = error; }
    expect((await fixture.cleanup()).kind).toBe("removed");
    if (failed) throw failed;
  }, 60_000);

  test("two owners removing at once leave one withdrawal, and putting back returns the wine", async () => {
    const owner = await signIn(fixture, "noGrant");
    const made = await createRestaurant(owner, { requestKey: randomUUID(), businessName: `List ${fixture.runId}`, venueName: "Dining room", places: ["Cellar"] });
    const scope = { businessId: made.businessId, venueId: made.venueId };
    venue = scope;
    const { wines: [wine] } = await addWines(owner, { requestKey: randomUUID(), ...scope, wines: [{ producer: `List ${fixture.runId}`, wine: "Village Rouge", vintageKind: "year", vintageYear: 2020, volumeMl: 750 }] });
    const page = (view: "listed" | "removed") => readWineList(owner, scope, { view, search: "", after: null });
    expect((await page("listed")).wines.map((row) => row.approvalId)).toEqual([wine.approvalId]);

    // Two accounts: one account's own requests wait for each other before they reach the list.
    await setTeamAccess(owner, { businessId: scope.businessId, venueId: null, email: fixture.actors.a2.email, role: "owner" });
    const partner = await signIn(fixture, "a2");
    const remove = (client: typeof owner, name: "noGrant" | "a2") => changeWineList(client, { action: "remove", requestKey: randomUUID(), accountId: fixture.actors[name].id, ...scope, approvalId: wine.approvalId });
    const outcomes = await Promise.allSettled([remove(owner, "noGrant"), remove(partner, "a2")]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const lost = outcomes.find((outcome) => outcome.status === "rejected");
    expect(lost?.status === "rejected" && lost.reason instanceof ListRefusal ? lost.reason.code : lost).toBe("LIST_CHANGED");
    expect(await readApprovedCatalog(owner, scope)).toEqual([]);
    const removed = await page("removed");
    expect(removed.wines).toHaveLength(1);

    const body = { action: "put_back" as const, requestKey: randomUUID(), accountId: fixture.actors.noGrant.id, ...scope, approvalId: removed.wines[0].approvalId };
    const [first, second] = await Promise.all([changeWineList(owner, body), changeWineList(owner, body)]);
    expect(second.approvalId).toBe(first.approvalId);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect((await readApprovedCatalog(owner, scope)).map((row) => row.packageId)).toEqual([wine.packageId]);
    expect(ownerQuery(`select count(*) from public.pilot_catalog_approvals where business_id = ${sqlLiteral(scope.businessId)}::uuid`)).toEqual(["2"]);
  }, 60_000);
});

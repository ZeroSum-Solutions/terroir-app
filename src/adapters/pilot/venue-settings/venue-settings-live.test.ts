// @vitest-environment node
//
// Live checks for venue settings (migration 0179) through the real PostgREST, Auth and row-level security, with
// ordinary signed-in clients only: "not set" read as such, a time zone the database does not know, every zone the app
// offers, a double submit with one request key, two owners saving from one version, who reads and who writes, another business,
// and a currency held by a recorded cost.
//
// NOT HERE: a delivery recording a cost while the currency changes. The owner SQL helper runs one guarded transaction
// at a time, so two open transactions cannot be staged from this file. The SQL suite supabase/tests/0179_venue_settings.sql
// covers the rules row by row, and the lock order is read from the source.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>` (see the agent live helper's header).
// With no live variables the suite is skipped, and a skip is not a pass.
//
// CLEANUP: nothing here commits stock. Every row of the restaurant this file makes is deleted in the owner session
// before the fixture's own cleanup, which must then report "removed".
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { ownerQuery, ownerSql, runLive, signIn } from "@/adapters/agents/context/live.test-helper";
import { addVenue, addWines, createRestaurant, setTeamAccess } from "@/adapters/pilot/setup/onboarding";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { VENUE_TIME_ZONES } from "@/domains/pilot/venue-settings/time-zone-list";
import type { VenueScope } from "@/domains/pilot/venue-settings/currency-port";
import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { readVenueSettings, saveVenueSettings, venueCurrencyReader, VenueSettingsRefusal } from "./venue-settings";

let fixture: PilotFreshFixture;
let scope: VenueScope;
const PARIS: VenueSettingsValues = { timeZone: "Europe/Paris", dayStartHour: 5, currency: "EUR" };
const save = (expectedVersion: number, settings: VenueSettingsValues, requestKey: string = randomUUID()) => ({ requestKey, ...scope, expectedVersion, settings });

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof VenueSettingsRefusal) return error.code;
    throw error;
  }
  throw new Error("expected a refusal");
}

/** Removes the restaurant this file made, children first, then checks that nothing of it is left. */
function removeRestaurant(): void {
  if (!scope) return;
  const id = `${sqlLiteral(scope.businessId)}::uuid`, source = `source_system = 'owner_entry' and source_id like ${sqlLiteral(`${scope.businessId}:%`)}`;
  const [group] = ownerQuery(`select group_id from public.businesses where id = ${id}`);
  ownerSql(`
    delete from public.pilot_venue_settings where owner_tenant_id = ${id};
    delete from public.pilot_setup_requests where business_id = ${id};
    delete from public.scope_grants where tenant_id = ${id};
    delete from public.pilot_catalog_approvals where business_id = ${id};
    delete from public.pilot_packages where ${source};
    delete from public.pilot_releases where ${source};
    delete from public.pilot_wines where ${source};
    delete from public.pilot_producers where ${source};
    delete from public.custody_locations where tenant_id = ${id} and parent_location_id is not null;
    delete from public.custody_locations where tenant_id = ${id};
    delete from public.venues where business_id = ${id};
    delete from public.businesses where id = ${id};
    delete from public.tenants where id = ${id};
    ${group ? `delete from public.operating_groups where id = ${sqlLiteral(group)}::uuid;` : ""}
  `);
  expect(ownerQuery(`select (select count(*) from public.tenants where id = ${id})
    + (select count(*) from public.pilot_venue_settings where owner_tenant_id = ${id})
    + (select count(*) from public.pilot_setup_requests where business_id = ${id})`)).toEqual(["0"]);
}

describe.skipIf(!runLive).sequential("venue settings against the live schema, RLS and Auth", () => {
  beforeAll(async () => {
    fixture = await createPilotFreshFixture();
    const owner = await signIn(fixture, "noGrant");
    const made = await createRestaurant(owner, { requestKey: randomUUID(), businessName: `Settings ${fixture.runId}`, venueName: "Dining room", places: ["Cellar"] });
    scope = { businessId: made.businessId, venueId: made.venueId };
    // A second owner, with their own sign-in and their own request keys.
    await setTeamAccess(owner, { businessId: scope.businessId, venueId: null, email: fixture.actors.a1.email, role: "owner" });
  }, 60_000);

  afterAll(async () => {
    if (!fixture) return;
    let failed: unknown;
    try { removeRestaurant(); } catch (error) { failed = error; }
    expect((await fixture.cleanup()).kind).toBe("removed");
    if (failed) throw failed;
  }, 60_000);

  test("a new venue has nothing set, and the currency port says so", async () => {
    const owner = await signIn(fixture, "noGrant");
    expect(await readVenueSettings(owner, scope)).toEqual({
      version: 1, ...scope, settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: true, recordedCurrencies: [],
    });
    expect(await venueCurrencyReader(owner)(scope)).toEqual({ kind: "not_set" });
  }, 60_000);

  test("the database refuses a time zone it does not know, and nothing is stored", async () => {
    const owner = await signIn(fixture, "noGrant");
    expect(await refusal(saveVenueSettings(owner, save(0, { ...PARIS, timeZone: "Mars/Olympus" })))).toBe("SETUP_REQUEST_INVALID");
    expect((await readVenueSettings(owner, scope)).settingsVersion).toBe(0);
  }, 60_000);

  test("the database knows every time zone the app offers, by that exact name", () => {
    const names = `array[${VENUE_TIME_ZONES.map(sqlLiteral).join(",")}]`;
    expect(ownerQuery(`select coalesce(string_agg(z, ', '), 'none') from unnest(${names}) z where not setup_internal.known_time_zone(z)`)).toEqual(["none"]);
  }, 60_000);

  test("a double submit saves once", async () => {
    const owner = await signIn(fixture, "noGrant");
    const first = save(0, PARIS);
    const both = await Promise.all([saveVenueSettings(owner, first), saveVenueSettings(owner, first)]);
    expect(both.map((result) => [result.settingsVersion, result.replayed]).sort()).toEqual([[1, false], [1, true]]);
    expect(await readVenueSettings(owner, scope)).toMatchObject({ ...PARIS, settingsVersion: 1 });
  }, 60_000);

  test("two owners save the first settings of a venue at once: one is saved, the other is told, and nothing is mixed", async () => {
    const [one, two] = [await signIn(fixture, "noGrant"), await signIn(fixture, "a1")];
    const terrace = await addVenue(one, { requestKey: randomUUID(), businessId: scope.businessId, venueName: "Terrace", places: [] });
    const there = { businessId: scope.businessId, venueId: terrace.venueId };
    const choices: VenueSettingsValues[] = [{ timeZone: "Europe/Rome", dayStartHour: 3, currency: "EUR" }, { timeZone: "America/New_York", dayStartHour: 4, currency: "USD" }];
    const outcomes = await Promise.allSettled([one, two].map((client, index) => saveVenueSettings(client, { ...save(0, choices[index]), ...there })));
    const won = outcomes.findIndex((outcome) => outcome.status === "fulfilled"), lost = outcomes[1 - won];
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(lost.status === "rejected" && lost.reason).toEqual(new VenueSettingsRefusal("VENUE_SETTINGS_STALE"));
    expect(await readVenueSettings(two, there)).toMatchObject({ ...choices[won], settingsVersion: 1, canEdit: true });
  }, 60_000);

  test("two owners change one version at once: one is saved and the other is stale", async () => {
    const [owner, second] = [await signIn(fixture, "noGrant"), await signIn(fixture, "a1")];
    const outcomes = await Promise.allSettled([
      saveVenueSettings(owner, save(1, { ...PARIS, dayStartHour: 6 })), saveVenueSettings(second, save(1, { ...PARIS, dayStartHour: 7 })),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const lost = outcomes.find((outcome) => outcome.status === "rejected");
    expect(lost?.status === "rejected" && lost.reason).toEqual(new VenueSettingsRefusal("VENUE_SETTINGS_STALE"));
    const stored = await readVenueSettings(owner, scope);
    expect(stored.settingsVersion).toBe(2);
    expect(stored.dayStartHour).toBe(outcomes[0].status === "fulfilled" ? 6 : 7);
  }, 60_000);

  test("a member reads and cannot save; another business sees nothing", async () => {
    const owner = await signIn(fixture, "noGrant");
    await setTeamAccess(owner, { businessId: scope.businessId, venueId: scope.venueId, email: fixture.actors.a2.email, role: "server" });
    const member = await signIn(fixture, "a2");
    expect(await readVenueSettings(member, scope)).toMatchObject({ timeZone: "Europe/Paris", currency: "EUR", canEdit: false, recordedCurrencies: null });
    expect(await refusal(saveVenueSettings(member, save(2, { ...PARIS, currency: "USD" })))).toBe("SETUP_NOT_OWNER");

    const other = await signIn(fixture, "b1");
    expect(await refusal(readVenueSettings(other, scope))).toBe("VENUE_SETTINGS_DENIED");
    expect(await refusal(saveVenueSettings(other, save(2, PARIS)))).toBe("SETUP_NOT_OWNER");
    // The table itself, past the read function: the row policy hides it, and nobody writes it directly.
    // The row is asked for by id and the generated types may not know the table yet, hence the plain client shape.
    const table = (client: unknown) => (client as { from: (name: string) => {
      select: (columns: string) => { eq: (column: string, value: string) => PromiseLike<{ data: unknown[] | null; error: unknown }> };
      update: (row: object) => { eq: (column: string, value: string) => PromiseLike<{ error: { code?: string } | null }> };
    } }).from("pilot_venue_settings");
    expect((await table(other).select("venue_id").eq("venue_id", scope.venueId)).data).toEqual([]);
    expect((await table(member).select("venue_id").eq("venue_id", scope.venueId)).data).toHaveLength(1);
    expect((await table(owner).update({ currency: "USD" }).eq("venue_id", scope.venueId)).error?.code).toBe("42501");
  }, 60_000);

  test("a recorded cost holds the currency", async () => {
    const owner = await signIn(fixture, "noGrant");
    const { wines } = await addWines(owner, { requestKey: randomUUID(), ...scope, wines: [
      { producer: `Settings ${fixture.runId} Domaine`, wine: "Village Rouge", vintageKind: "year", vintageYear: 2020, volumeMl: 750 },
    ] });
    ownerSql(`insert into public.pilot_approval_costs(approval_id, cost_minor, currency, recorded_by)
      values (${sqlLiteral(wines[0].approvalId)}, 900, 'EUR', ${sqlLiteral(fixture.actors.noGrant.id)});`);
    const stored = await readVenueSettings(owner, scope);
    expect(stored.recordedCurrencies).toEqual(["EUR"]);
    const values = { timeZone: stored.timeZone, dayStartHour: stored.dayStartHour };
    expect(await refusal(saveVenueSettings(owner, save(2, { ...values, currency: "USD" })))).toBe("VENUE_CURRENCY_IN_USE");
    expect(await refusal(saveVenueSettings(owner, save(2, { ...values, currency: null })))).toBe("VENUE_CURRENCY_IN_USE");
    // The other settings stay free.
    expect(await saveVenueSettings(owner, save(2, { timeZone: "Europe/Lisbon", dayStartHour: null, currency: "EUR" }))).toMatchObject({ settingsVersion: 3, dayStartHour: null });
    expect(await venueCurrencyReader(owner)(scope)).toEqual({ kind: "set", currency: "EUR" });
  }, 60_000);
});

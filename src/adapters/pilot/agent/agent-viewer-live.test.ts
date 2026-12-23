// @vitest-environment node
//
// Live denial tests for the agent viewer: the separate actor the CLI and MCP
// sign in as. It holds one A1 grant with catalog visibility only and zero
// legacy memberships. These tests call the database directly as that actor
// through PostgREST, the way a leaked agent session could, and require every
// stock-changing function, every table write, cost projections, and
// cross-tenant reads to refuse it, with the stock ledger left unchanged. The
// one write it may make is its own chat state through the three 0171
// conversation functions (see ALLOWED_CONVERSATION_FUNCTIONS), and only for
// its own conversation in its own venue. Like any signed-in account it may also
// open a restaurant of its own (see OWN_RESTAURANT_FUNCTION), never change this one.
//
// Runs only through `pnpm verify:phase <this file>`, which verifies the local
// stack and hands over the live variables with its marker; live variables
// handed over any other way fail the file at load (see
// scripts/local/live-verification.mjs).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "vitest";

import { actorIdOf, insertBusinessGrant, ownerSql, raiseGrantFlags, signIn, venueGrantIdOf, withLedgerFixture } from "@/adapters/agents/context/live.test-helper";
import { readBottleHistory } from "@/adapters/pilot/bottle-history";
import { commitPhysicalRequest } from "@/adapters/pilot/physical-ledger";
import { addWines, createRestaurant, setTeamAccess } from "@/adapters/pilot/setup/onboarding";
import { saveVenueSettings } from "@/adapters/pilot/venue-settings/venue-settings";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createServiceCommand } from "@/domains/custody/physical-command";
import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { freshId, liveRunRequested, loadFreshRuntimeEnv, ownerTargetFor, type VerifiedRuntime } from "@/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { findReadCommand } from "./read-commands";

const runLive = liveRunRequested();

/**
 * Every public `pilot_*` function/procedure `authenticated` may execute that is
 * not read-only. A new one fails the pin below until it gets a denial case here.
 */
const PILOT_WRITERS = [
  "pilot_agent_confirm", "pilot_agent_propose", "pilot_agent_read_proposal_cost", "pilot_agent_reject",
  "pilot_agent_undo", "pilot_assert_wine_facts", "pilot_begin_count", "pilot_commit_batch_move", "pilot_commit_collection", "pilot_commit_count",
  "pilot_commit_physical_service", "pilot_commit_pos", "pilot_commit_pos_import", "pilot_commit_pos_mapping",
  "pilot_commit_pour_comp", "pilot_commit_prepared_receiving_cost", "pilot_commit_receipt", "pilot_commit_venue_place",
  "pilot_commit_write_off", "pilot_list_put_back", "pilot_list_remove", "pilot_list_replace",
  "pilot_materialize_bottles", "pilot_materialize_bottles_batch", "pilot_read_receiving_cost_draft", "pilot_save_stock_level", "pilot_setup_add_venue", "pilot_setup_add_wines",
  "pilot_set_wine_prices", "pilot_setup_save_venue_settings",
  "pilot_setup_update_venue", "pilot_team_list", "pilot_team_revoke", "pilot_team_set_access", "pilot_write_receiving_cost_draft",
] as const;

/**
 * 0175 lets any signed-in account open one restaurant of its own. It names no
 * business, so it cannot reach the one the agent views; not called here because a
 * restaurant is never deleted. The onboarding live suite covers it.
 */
const OWN_RESTAURANT_FUNCTION = "pilot_setup_create_restaurant";

/**
 * The 0171 conversation functions, the only non-read-only pilot functions the
 * agent viewer may execute. They write chat state only, for the caller's own
 * conversation. The database has no marker that tells a machine actor from a
 * person (0152 actors), and chat admission needs only catalog visibility
 * (src/lib/pilot/scope-context.ts), so refusing the viewer here would also
 * refuse every view-only person. Every name in PILOT_WRITERS stays refused.
 */
const ALLOWED_CONVERSATION_FUNCTIONS = [
  "pilot_agent_conversation_begin", "pilot_agent_conversation_complete", "pilot_agent_conversation_forget",
] as const;

/** Located from this file through import.meta.url, which the live-suite admission scan accepts. */
const CONVERSATION_MIGRATION = new URL("../../../../supabase/migrations/0171_agent_conversation_state.sql", import.meta.url);

/** The public pilot functions a migration's text creates, sorted. */
function createdPilotFunctions(sql: string): string[] {
  return [...sql.matchAll(/create\s+(?:or\s+replace\s+)?(?:function|procedure)\s+public\.(pilot_\w+)\s*\(/gi)]
    .map((match) => match[1].toLowerCase()).sort();
}

/**
 * The exhaustive pin. Empty when the executable writer set is exactly the
 * refused writers plus the allowance, the two lists do not overlap, and the
 * allowance is exactly the functions the conversation migration creates.
 */
function writerPinProblems(executable: readonly string[], writers: readonly string[], allowed: readonly string[], migrationFunctions: readonly string[]): string[] {
  const problems: string[] = [];
  const union = [...new Set([...writers, ...allowed])].sort();
  const actual = [...executable].sort();
  if (JSON.stringify(actual) !== JSON.stringify(union)) problems.push(`executable ${actual.join(",")} is not writers plus allowance ${union.join(",")}`);
  for (const name of allowed) if (writers.includes(name)) problems.push(`${name} is both refused and allowed`);
  if (JSON.stringify([...allowed].sort()) !== JSON.stringify([...migrationFunctions].sort())) {
    problems.push(`allowance ${[...allowed].sort().join(",")} is not the conversation functions ${[...migrationFunctions].sort().join(",")}`);
  }
  return problems;
}

describe("the agent viewer writer pin", () => {
  const migrationFunctions = createdPilotFunctions(readFileSync(CONVERSATION_MIGRATION, "utf8"));
  const executable = [...PILOT_WRITERS, ...ALLOWED_CONVERSATION_FUNCTIONS].sort();

  test("the allowance is exactly the functions the conversation migration creates", () => {
    expect(migrationFunctions).toEqual([...ALLOWED_CONVERSATION_FUNCTIONS].sort());
    expect(writerPinProblems(executable, PILOT_WRITERS, ALLOWED_CONVERSATION_FUNCTIONS, migrationFunctions)).toEqual([]);
  });

  test("fails when one allowed name is dropped", () => {
    for (const dropped of ALLOWED_CONVERSATION_FUNCTIONS) {
      const allowed = ALLOWED_CONVERSATION_FUNCTIONS.filter((name) => name !== dropped);
      expect(writerPinProblems(executable, PILOT_WRITERS, allowed, migrationFunctions), dropped).not.toEqual([]);
    }
  });

  test("fails when one refused writer is moved into the allowance", () => {
    for (const moved of PILOT_WRITERS) {
      const writers = PILOT_WRITERS.filter((name) => name !== moved);
      const allowed = [...ALLOWED_CONVERSATION_FUNCTIONS, moved];
      expect(writerPinProblems(executable, writers, allowed, migrationFunctions), moved).not.toEqual([]);
    }
  });

  test("fails when a new executable writer is neither refused nor allowed", () => {
    const grown = [...executable, "pilot_new_writer"];
    expect(writerPinProblems(grown, PILOT_WRITERS, ALLOWED_CONVERSATION_FUNCTIONS, migrationFunctions)).not.toEqual([]);
  });
});

let fixture: PilotFreshFixture;
let agent: SupabaseClient;
let a1Cost: SupabaseClient;

let firstRuntime: VerifiedRuntime | undefined;
function ownerQuery(sql: string): string[] {
  firstRuntime ??= loadFreshRuntimeEnv();
  return runOwnerQuery(ownerTargetFor(firstRuntime), sql);
}

function mutableRowCounts(target: PilotFreshFixture = fixture): { ops: number; facts: number; drafts: number; proposals: number; proposalEvents: number } {
  const businesses = `${sqlLiteral(target.ids.businesses.a)}, ${sqlLiteral(target.ids.businesses.b)}`;
  const [ops, facts, drafts, proposals, proposalEvents] = ownerQuery(`
    select count(*) from public.stock_operations where owner_tenant_id in (${businesses})
    union all
    select count(*) from public.pilot_wine_fact_assertions where owner_tenant_id in (${businesses})
    union all
    select count(*) from public.pilot_receiving_cost_drafts where owner_tenant_id in (${businesses})
    union all
    select count(*) from public.agent_proposals where owner_tenant_id in (${businesses})
    union all
    select count(*) from public.agent_proposal_events where owner_tenant_id in (${businesses})
  `).map(Number);
  return { ops: ops ?? 0, facts: facts ?? 0, drafts: drafts ?? 0, proposals: proposals ?? 0, proposalEvents: proposalEvents ?? 0 };
}

/** Row count and a digest of every row's content, per table, for both fixture businesses. */
function mutableRowSnapshot(
  target: PilotFreshFixture = fixture,
  tables: readonly string[] = ["stock_operations", "pilot_wine_fact_assertions", "pilot_receiving_cost_drafts", "agent_proposals", "agent_proposal_events"],
): Record<string, string> {
  const businesses = `${sqlLiteral(target.ids.businesses.a)}, ${sqlLiteral(target.ids.businesses.b)}`;
  const rows = ownerQuery(tables.map((table) => `
    select count(*)::text || ':' || coalesce(md5(string_agg(t::text, '|' order by t::text)), '-')
    from public.${table} t where t.owner_tenant_id in (${businesses})`).join("\n    union all\n"));
  return Object.fromEntries(tables.map((table, index) => [table, rows[index] ?? ""]));
}

/** Every table a stock command writes. */
const LEDGER_TABLES = [
  "stock_operations", "stock_movements", "stock_postings", "stock_balances", "physical_bottles", "physical_stock_events",
] as const;

const hash = (n: number) => n.toString(16).padStart(64, "0");

/** One valid price line: a first bottle price, from now. */
const bottlePrice = (approvalId: string) => ({
  approvalId, serving: "bottle", pourMl: null, expectedPriceId: null, amountMinor: "4200", taxBasis: "before_tax", startsAt: null,
});

/** Arguments shaped well enough to get past each function's input checks. */
function writerCall(name: (typeof PILOT_WRITERS)[number]): Record<string, unknown> {
  const business = fixture.ids.businesses.a;
  const venue = fixture.ids.venues.a1;
  const physical = { p_tenant_id: business, p_venue_id: venue, p_operation_key: randomUUID(), p_command: {} };
  switch (name) {
    case "pilot_agent_propose":
      return {
        p_business_id: business, p_venue_id: venue, p_id: randomUUID(), p_kind: "receive.commit",
        p_payload: {
          approvalId: fixture.ids.catalog.approvalId, packageId: fixture.ids.catalog.packageId,
          packageCount: "1", sourceRef: "agent denial", operationKey: randomUUID(),
        },
        p_proposer: "agent", p_agent_role: "receiving",
      };
    case "pilot_agent_confirm":
      return { p_business_id: business, p_venue_id: venue, p_id: randomUUID(), p_digest: "0".repeat(64) };
    case "pilot_agent_reject":
      return { p_business_id: business, p_venue_id: venue, p_id: randomUUID(), p_digest: "0".repeat(64), p_reason: "agent denial" };
    case "pilot_agent_undo":
      return { p_business_id: business, p_venue_id: venue, p_id: randomUUID(), p_digest: "0".repeat(64), p_undo_key: randomUUID(), p_reason: "agent denial" };
    case "pilot_agent_read_proposal_cost":
      return { p_business_id: business, p_venue_id: venue, p_id: randomUUID() };
    case "pilot_commit_receipt":
      return { p_business_id: business, p_venue_id: venue, p_operation_key: randomUUID(), p_command: {
        version: 1, kind: "receive", approval_id: fixture.ids.catalog.approvalId,
        package_id: fixture.ids.catalog.packageId, package_count: "1", source_ref: "agent denial", cost: null,
      } };
    case "pilot_commit_prepared_receiving_cost":
      return { p_business_id: business, p_venue_id: venue, p_id: randomUUID(), p_revision: 0, p_submission: {} };
    case "pilot_write_receiving_cost_draft":
      return { p_business_id: business, p_venue_id: venue, p_id: randomUUID(), p_expected_revision: 0, p_action: "save", p_value: {} };
    case "pilot_read_receiving_cost_draft":
      return { p_business_id: business, p_venue_id: venue, p_id: randomUUID() };
    case "pilot_commit_venue_place":
      return { ...physical, p_command: {
        version: 1, kind: "create", placeId: randomUUID(), parentId: randomUUID(), placeKind: "room", name: "Agent denial room",
      } };
    // The batch commands check their input before the grant, so an empty command would be refused as bad input.
    case "pilot_materialize_bottles_batch":
      return { ...physical, p_command: { version: 1, lotIds: [randomUUID()] } };
    case "pilot_commit_batch_move":
      return { ...physical, p_command: {
        version: 1, kind: "batch_move", packageId: fixture.ids.catalog.packageId,
        sourcePlaceId: randomUUID(), destinationPlaceId: randomUUID(), quantity: 1, expectedSourceCount: 1,
        reason: "Agent denial move", confirmsBottlesPresent: true,
      } };
    case "pilot_setup_add_venue":
      return { p_request_key: randomUUID(), p_business_id: business, p_venue_name: "Agent denial venue", p_places: [] };
    case "pilot_setup_update_venue":
      return { p_business_id: business, p_venue_id: venue, p_venue_name: "Agent denial venue", p_places: [] };
    case "pilot_setup_add_wines":
      return { p_request_key: randomUUID(), p_business_id: business, p_venue_id: venue, p_wines: [
        { producer: "Agent denial", wine: "Agent denial", vintageKind: "non_vintage", volumeMl: 750 },
      ] };
    case "pilot_setup_save_venue_settings":
      // A save an owner of this venue could make: its recorded cost is in EUR and nothing is set yet.
      return { p_request_key: randomUUID(), p_business_id: business, p_venue_id: venue, p_expected_version: 0,
        p_settings: { timeZone: "Europe/Paris", dayStartHour: 5, currency: "EUR" } };
    case "pilot_list_remove":
    case "pilot_list_put_back":
      return { p_request_key: randomUUID(), p_business_id: business, p_venue_id: venue, p_approval_id: fixture.ids.catalog.approvalId };
    case "pilot_list_replace":
      return { p_request_key: randomUUID(), p_business_id: business, p_venue_id: venue, p_approval_id: fixture.ids.catalog.approvalId,
        p_wine: { producer: "Agent denial", wine: "Agent denial", vintageKind: "non_vintage", volumeMl: 750 } };
    case "pilot_set_wine_prices":
      return { p_request_key: randomUUID(), p_business_id: business, p_venue_id: venue, p_currency: "EUR",
        p_lines: [bottlePrice(fixture.ids.catalog.approvalId)] };
    case "pilot_save_stock_level":
      // A first level an owner or manager of this venue could save for its listed wine.
      return { p_request_key: randomUUID(), p_business_id: business, p_venue_id: venue, p_package_id: fixture.ids.catalog.packageId,
        p_expected_version: 0, p_min_packages: 6 };
    case "pilot_team_list":
      return { p_business_id: business };
    case "pilot_team_revoke":
      return { p_business_id: business, p_grant_id: randomUUID() };
    case "pilot_team_set_access":
      return { p_business_id: business, p_venue_id: venue, p_email: fixture.actors.agent.email, p_role: "manager" };
    default:
      return physical;
  }
}

/** The columns the exact-bottle read selects (stock-query/exact-bottles.ts, which live-suite admission does not allow here). */
const BOTTLE_COLUMNS = "bottle_id,owner_tenant_id,venue_id,lot_id,wine_id,package_id,captured_capacity_ml,"
  + "remaining_ml,state_version,status,custody_location_id,location_label,identity_snapshot";

/** Receives two bottles at a venue as the operator; returns the receipt id. */
async function receiveTwo(operator: SupabaseClient, at: { business: string; venue: string; approvalId: string; packageId: string }): Promise<string> {
  const receipt = await operator.rpc("pilot_commit_receipt", {
    p_business_id: at.business, p_venue_id: at.venue, p_operation_key: randomUUID(),
    p_command: { version: 1, kind: "receive", source_ref: "agent viewer reads", cost: null,
      approval_id: at.approvalId, package_id: at.packageId, package_count: "2" },
  });
  expect(receipt.error).toBeNull();
  return (receipt.data as { receipt_id: string }).receipt_id;
}

/** Tracks a receipt's bottles one by one; returns its lot and the bottle ids. */
async function trackBottles(operator: SupabaseClient, at: { business: string; venue: string; receiptId: string }) {
  const [lotId] = ownerQuery(`select l.id from public.stock_lots l
    join public.receipt_line_dispositions d on d.id = l.origin_disposition_id
    join public.receipt_lines rl on rl.id = d.receipt_line_id
    where rl.receipt_id = ${sqlLiteral(at.receiptId)} order by l.id limit 1`);
  const made = await operator.rpc("pilot_materialize_bottles", {
    p_tenant_id: at.business, p_venue_id: at.venue, p_operation_key: randomUUID(), p_command: { version: 1, lotId },
  });
  expect(made.error).toBeNull();
  return { lotId, bottleIds: (made.data as { bottleIds: string[] }).bottleIds };
}

describe.skipIf(!runLive).sequential("agent viewer cannot change pilot stock through the database", () => {
  beforeAll(async () => {
    fixture = await createPilotFreshFixture();
    agent = (await fixture.createJwtClient("agent")).client;
    a1Cost = (await fixture.createJwtClient("a1Cost")).client;
  }, 30_000);

  afterAll(async () => {
    if (fixture) expect((await fixture.cleanup()).kind).toBe("removed");
  }, 30_000);

  test("the pinned writer list matches every non-read-only pilot function or procedure authenticated can execute", () => {
    const all = ownerQuery(`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like 'pilot\\_%' and p.prokind in ('f', 'p') and p.provolatile = 'v'
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')
      order by 1`);
    expect(all).toContain(OWN_RESTAURANT_FUNCTION);
    const executable = all.filter((name) => name !== OWN_RESTAURANT_FUNCTION);
    const migrationFunctions = createdPilotFunctions(readFileSync(CONVERSATION_MIGRATION, "utf8"));
    expect(writerPinProblems(executable, PILOT_WRITERS, ALLOWED_CONVERSATION_FUNCTIONS, migrationFunctions)).toEqual([]);
    expect(executable).toEqual([...PILOT_WRITERS, ...ALLOWED_CONVERSATION_FUNCTIONS].sort());
  });

  // stock_adjustments (0063) is the legacy restaurant-scoped table, outside the
  // pilot ledger; its RLS write policies are the legacy ACL work's business.
  test("authenticated holds no direct table or column write privilege on pilot, stock, scope or collection tables", () => {
    const directWritable = ownerQuery(`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p', 'v')
        and (c.relname like 'pilot\\_%' or c.relname like 'stock\\_%' or c.relname like 'physical\\_%'
          or c.relname like 'receipt\\_%' or c.relname like 'custody\\_%' or c.relname like 'collection\\_%'
          or c.relname like 'agent\\_%'
          or c.relname in ('actors', 'tenants', 'businesses', 'venues', 'scope_grants', 'operating_groups', 'receipts', 'personal_contexts'))
        and c.relname <> 'stock_adjustments'
        and (has_table_privilege('authenticated', c.oid, 'INSERT') or has_table_privilege('authenticated', c.oid, 'UPDATE')
          or has_table_privilege('authenticated', c.oid, 'DELETE') or has_table_privilege('authenticated', c.oid, 'TRUNCATE')
          or has_any_column_privilege('authenticated', c.oid, 'INSERT') or has_any_column_privilege('authenticated', c.oid, 'UPDATE'))
      order by 1`);
    expect(directWritable).toEqual([]);
  });

  test("the agent holds no legacy owner membership, reads only its venue and sees no write capability", async () => {
    const memberships = ownerQuery(
      `select count(*) from public.memberships where user_id = ${sqlLiteral(fixture.actors.agent.id)}`,
    );
    expect(Number(memberships[0])).toBe(0);

    const venues = await agent.from("venues").select("id");
    expect(venues.error).toBeNull();
    expect(venues.data?.map((row) => row.id)).toEqual([fixture.ids.venues.a1]);

    const grants = await agent.from("scope_grants")
      .select("can_view_catalog,view_cost,can_receive,can_correct,enter_cost,can_service,can_count,can_manage_collection,can_reconcile_pos,can_manage_places,can_place_sealed");
    expect(grants.error).toBeNull();
    expect(grants.data).toEqual([{
      can_view_catalog: true, view_cost: false, can_receive: false, can_correct: false, enter_cost: false,
      can_service: false, can_count: false, can_manage_collection: false, can_reconcile_pos: false,
      can_manage_places: false, can_place_sealed: false,
    }]);
  });

  test("the agent cannot read seeded cost projections (positive control: a1Cost can)", async () => {
    const ownerCosts = await a1Cost.from("pilot_v1_approved_catalog_cost")
      .select("approval_id,cost_minor,currency")
      .eq("approval_id", fixture.ids.catalog.approvalId);
    expect(ownerCosts.error).toBeNull();
    expect(ownerCosts.data).toEqual([{ approval_id: fixture.ids.catalog.approvalId, cost_minor: 4250, currency: "EUR" }]);

    const agentCostView = await agent.from("pilot_v1_approved_catalog_cost")
      .select("approval_id,cost_minor,currency")
      .eq("approval_id", fixture.ids.catalog.approvalId);
    expect(agentCostView.error).toBeNull();
    expect(agentCostView.data).toEqual([]);

    const agentCostTable = await agent.from("pilot_approval_costs")
      .select("approval_id,cost_minor")
      .eq("approval_id", fixture.ids.catalog.approvalId);
    if (agentCostTable.error) {
      expect(agentCostTable.error.code).toBe("42501");
      expect(agentCostTable.data).toBeNull();
    } else {
      expect(agentCostTable.data).toEqual([]);
    }
  });

  test.each(PILOT_WRITERS)("%s refuses the agent with a permission error", async (name) => {
    const before = mutableRowCounts();
    const result = await agent.rpc(name, writerCall(name));
    expect(result.data ?? null).toBeNull();
    expect(result.error?.code).toBe("42501");
    expect(result.error?.message).toMatch(/^pilot_(setup_|team_|list_|set_wine_prices$)/.test(name) ? /^SETUP_NOT_OWNER$/ : /_DENIED$/);
    expect(mutableRowCounts()).toEqual(before);
  });

  test("a refused venue settings save stores no settings and no request key", async () => {
    const call = writerCall("pilot_setup_save_venue_settings");
    const refused = await agent.rpc("pilot_setup_save_venue_settings", call);
    expect(refused.error?.code).toBe("42501");
    expect(refused.error?.message).toBe("SETUP_NOT_OWNER");
    expect(ownerQuery(`
      select (select count(*) from public.pilot_venue_settings where venue_id = ${sqlLiteral(fixture.ids.venues.a1)})
        + (select count(*) from public.pilot_setup_requests where request_key = ${sqlLiteral(String(call.p_request_key))})`)).toEqual(["0"]);
  });

  test("the agent, even as a venue member, cannot change a wine list, a price or a stock level (positive control: an owner runs the same request)", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      // A saved price is history and is never deleted, so this run is kept. The delivery marks it so for the fixture.
      const receiver = (await seeded.createJwtClient("a1Cost")).client;
      const receipt = await receiver.rpc("pilot_commit_receipt", {
        p_business_id: seeded.ids.businesses.a, p_venue_id: seeded.ids.venues.a1, p_operation_key: randomUUID(),
        p_command: {
          version: 1, kind: "receive", approval_id: seeded.ids.catalog.approvalId,
          package_id: seeded.ids.catalog.packageId, package_count: "1", source_ref: "list denial",
        },
      });
      expect(receipt.error).toBeNull();
      markCommitted();

      const owner = (await seeded.createJwtClient("noGrant")).client;
      const viewer = (await seeded.createJwtClient("agent")).client;
      const made = await createRestaurant(owner, { requestKey: randomUUID(), businessName: `Denial ${seeded.runId}`, venueName: "Dining room", places: [] });
      const scope = { businessId: made.businessId, venueId: made.venueId };
      const { wines: [wine] } = await addWines(owner, { requestKey: randomUUID(), ...scope, wines: [{ producer: `Denial ${seeded.runId}`, wine: "Rouge", vintageKind: "year", vintageYear: 2020, volumeMl: 750 }] });
      await saveVenueSettings(owner, { requestKey: randomUUID(), ...scope, expectedVersion: 0, settings: { timeZone: "Europe/Paris", dayStartHour: 5, currency: "EUR" } });
      await setTeamAccess(owner, { ...scope, email: seeded.actors.agent.email, role: "server" });

      const id = `${sqlLiteral(scope.businessId)}::uuid`;
      const snapshot = () => ownerQuery([["pilot_catalog_approvals", "business_id"], ["pilot_list_requests", "business_id"], ["pilot_list_replacements", "business_id"],
        ["pilot_setup_requests", "business_id"], ["pilot_wine_prices", "owner_tenant_id"],
        ["pilot_stock_levels", "owner_tenant_id"], ["pilot_stock_level_requests", "business_id"]].map(([table, column]) =>
        `select '${table}:' || count(*) || ':' || coalesce(md5(string_agg(t::text, '|' order by t::text)), '-') from public.${table} t where t.${column} = ${id}`).join(" union all "));
      const refusedThenRun = async (name: (typeof PILOT_WRITERS)[number], rest: Record<string, unknown>, denial = "SETUP_NOT_OWNER") => {
        const args = { p_request_key: randomUUID(), p_business_id: scope.businessId, p_venue_id: scope.venueId, ...rest };
        const before = snapshot();
        const refused = await viewer.rpc(name, args);
        expect(refused.data ?? null, name).toBeNull();
        expect([refused.error?.code, refused.error?.message], name).toEqual(["42501", denial]);
        expect(snapshot(), name).toEqual(before);
        const allowed = await owner.rpc(name, args);
        expect(allowed.error, name).toBeNull();
        expect(snapshot(), name).not.toEqual(before);
        return allowed.data as { approvalId: string };
      };
      await refusedThenRun("pilot_save_stock_level", { p_package_id: wine.packageId, p_expected_version: 0, p_min_packages: 6 }, "STOCK_LEVEL_DENIED");
      const removed = await refusedThenRun("pilot_list_remove", { p_approval_id: wine.approvalId });
      const back = await refusedThenRun("pilot_list_put_back", { p_approval_id: removed.approvalId });
      await refusedThenRun("pilot_set_wine_prices", { p_currency: "EUR", p_lines: [bottlePrice(back.approvalId)] });
      await refusedThenRun("pilot_list_replace", { p_approval_id: back.approvalId,
        p_wine: { producer: `Denial ${seeded.runId}`, wine: "Rouge corrected", vintageKind: "year", vintageYear: 2020, volumeMl: 750 } });
    });
  }, 60_000);

  test("alternate capability branches (reverse receipt, move sealed placement) also refuse the agent", async () => {
    const before = mutableRowCounts();
    const reverse = await agent.rpc("pilot_commit_receipt", {
      p_business_id: fixture.ids.businesses.a,
      p_venue_id: fixture.ids.venues.a1,
      p_operation_key: randomUUID(),
      p_command: { version: 1, kind: "reverse", receipt_id: randomUUID(), source_ref: "agent denial", reason: "agent denial" },
    });
    expect(reverse.error?.code).toBe("42501");
    expect(reverse.error?.message).toMatch(/_DENIED$/);

    const move = await agent.rpc("pilot_commit_venue_place", {
      p_tenant_id: fixture.ids.businesses.a,
      p_venue_id: fixture.ids.venues.a1,
      p_operation_key: randomUUID(),
      p_command: {
        version: 1, kind: "move", bottleId: randomUUID(), lotId: randomUUID(),
        packageId: fixture.ids.catalog.packageId, wineId: fixture.ids.catalog.wineId,
        capturedCapacityMl: 750, expectedVersion: 0, expectedRemainingMl: 750,
        expectedStatus: "sealed", expectedRetired: false,
        sourcePlaceId: randomUUID(), destinationPlaceId: randomUUID(),
        reason: "Agent denial move", confirmsSameBottlePresent: true,
      },
    });
    expect(move.error?.code).toBe("42501");
    expect(move.error?.message).toMatch(/_DENIED$/);
    expect(mutableRowCounts()).toEqual(before);
  });

  test("the agent cannot set up or move real bottles in a batch (positive control: a permitted person runs the same request)", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const viewer = (await seeded.createJwtClient("agent")).client;
      const person = (await seeded.createJwtClient("a1Cost")).client;
      const business = seeded.ids.businesses.a, venue = seeded.ids.venues.a1;
      const request = (command: Record<string, unknown>) => ({
        p_tenant_id: business, p_venue_id: venue, p_operation_key: randomUUID(), p_command: command,
      });
      const snapshot = () => mutableRowSnapshot(seeded, LEDGER_TABLES);
      // The refused request itself then succeeds for a permitted person, so only the permission was missing.
      const refusedThenRun = async (name: "pilot_materialize_bottles_batch" | "pilot_commit_batch_move", args: ReturnType<typeof request>) => {
        const before = snapshot();
        const refused = await viewer.rpc(name, args);
        expect(refused.data ?? null, name).toBeNull();
        expect(refused.error?.code, name).toBe("42501");
        expect(refused.error?.message, name).toMatch(/_DENIED$/);
        expect(snapshot(), name).toEqual(before);
        const allowed = await person.rpc(name, args);
        expect(allowed.error, name).toBeNull();
        expect(snapshot(), name).not.toEqual(before);
        return allowed.data;
      };

      const receipt = await person.rpc("pilot_commit_receipt", {
        p_business_id: business, p_venue_id: venue, p_operation_key: randomUUID(),
        p_command: {
          version: 1, kind: "receive", approval_id: seeded.ids.catalog.approvalId,
          package_id: seeded.ids.catalog.packageId, package_count: "3", source_ref: "batch denial",
        },
      });
      expect(receipt.error).toBeNull();
      markCommitted();
      const [lotId] = ownerQuery(`select id from public.stock_lots where owner_tenant_id = ${sqlLiteral(business)}`);
      raiseGrantFlags(seeded, "a1Cost", venue, ["can_count"]);
      expect(await refusedThenRun("pilot_materialize_bottles_batch", request({ version: 1, lotIds: [lotId] })))
        .toMatchObject({ createdBottles: 3, replayed: false });

      // The shared helper cannot raise the place flags. They are set on this run's own grant and put back.
      const grant = sqlLiteral(venueGrantIdOf(seeded, "a1Cost", venue));
      onTestFinished(() => ownerSql(`update public.scope_grants set can_manage_places = false, can_place_sealed = false where id = ${grant};`));
      ownerSql(`update public.scope_grants set can_manage_places = true, can_place_sealed = true where id = ${grant};`);
      const [home] = ownerQuery(`select distinct custody_location_id from public.physical_bottles where lot_id = ${sqlLiteral(lotId)}`);
      const bin = randomUUID();
      const place = await person.rpc("pilot_commit_venue_place", request({
        version: 1, kind: "create", placeId: bin, parentId: home, placeKind: "bin", name: "Batch denial bin",
      }));
      expect(place.error).toBeNull();
      expect(await refusedThenRun("pilot_commit_batch_move", request({
        version: 1, kind: "batch_move", packageId: seeded.ids.catalog.packageId.toLowerCase(), sourcePlaceId: home, destinationPlaceId: bin,
        quantity: 2, expectedSourceCount: 3, reason: "Put away", confirmsBottlesPresent: true,
      }))).toMatchObject({ movedCount: 2, replayed: false });
    });
  }, 60_000);

  test("direct inserts and a self-granted capability are refused", async () => {
    for (const table of ["stock_operations", "scope_grants", "pilot_catalog_approvals", "venues", "receipts", "agent_proposals", "agent_proposal_events"]) {
      const insert = await agent.from(table).insert({});
      expect(insert.error?.code, table).toBe("42501");
    }
    const escalate = await agent.from("scope_grants").update({ can_receive: true }).eq("venue_id", fixture.ids.venues.a1).select();
    expect(escalate.error?.code).toBe("42501");
    expect(mutableRowCounts()).toEqual({ ops: 0, facts: 0, drafts: 0, proposals: 0, proposalEvents: 0 });
  });

  test("the agent cannot confirm, reject, undo, or read cost on real seeded proposals", async () => {
    const seeded = await createPilotFreshFixture();
    try {
      const seededAgent = (await seeded.createJwtClient("agent")).client;
      const seededOwner = (await seeded.createJwtClient("a1Cost")).client;
      const business = seeded.ids.businesses.a;
      const venue = seeded.ids.venues.a1;

      const pendingId = randomUUID();
      const pendingRes = await seededOwner.rpc("pilot_agent_propose", {
        p_business_id: business, p_venue_id: venue, p_id: pendingId, p_kind: "receive.commit",
        p_payload: {
          approvalId: seeded.ids.catalog.approvalId, packageId: seeded.ids.catalog.packageId,
          packageCount: "1", sourceRef: "seeded pending", operationKey: randomUUID(),
        },
        p_proposer: "agent", p_agent_role: "receiving_agent",
      });
      expect(pendingRes.error).toBeNull();
      const pendingDigest = (pendingRes.data as { digest: string }).digest;

      const executedId = randomUUID();
      const executedPropose = await seededOwner.rpc("pilot_agent_propose", {
        p_business_id: business, p_venue_id: venue, p_id: executedId, p_kind: "receive.commit",
        p_payload: {
          approvalId: seeded.ids.catalog.approvalId, packageId: seeded.ids.catalog.packageId,
          packageCount: "1", sourceRef: "seeded executed", operationKey: randomUUID(),
        },
        p_proposer: "agent", p_agent_role: "receiving_agent",
      });
      expect(executedPropose.error).toBeNull();
      const executedDigest = (executedPropose.data as { digest: string }).digest;
      const executedConfirm = await seededOwner.rpc("pilot_agent_confirm", {
        p_business_id: business, p_venue_id: venue, p_id: executedId, p_digest: executedDigest,
      });
      expect(executedConfirm.error).toBeNull();
      expect((executedConfirm.data as { status: string }).status).toBe("executed");

      const before = mutableRowCounts(seeded);
      const beforeStatuses = ownerQuery(`
        select id || ':' || status || ':' || undo_state from public.agent_proposals
        where id in (${sqlLiteral(pendingId)}, ${sqlLiteral(executedId)}) order by id`);

      const confirm = await seededAgent.rpc("pilot_agent_confirm", {
        p_business_id: business, p_venue_id: venue, p_id: pendingId, p_digest: pendingDigest,
      });
      expect(confirm.error?.code).toBe("42501");
      expect(confirm.error?.message).toMatch(/_DENIED$/);

      const reject = await seededAgent.rpc("pilot_agent_reject", {
        p_business_id: business, p_venue_id: venue, p_id: pendingId, p_digest: pendingDigest, p_reason: "agent denial",
      });
      expect(reject.error?.code).toBe("42501");
      expect(reject.error?.message).toMatch(/_DENIED$/);

      const undo = await seededAgent.rpc("pilot_agent_undo", {
        p_business_id: business, p_venue_id: venue, p_id: executedId, p_digest: executedDigest,
        p_undo_key: randomUUID(), p_reason: "agent denial",
      });
      expect(undo.error?.code).toBe("42501");
      expect(undo.error?.message).toMatch(/_DENIED$/);

      const readCost = await seededAgent.rpc("pilot_agent_read_proposal_cost", {
        p_business_id: business, p_venue_id: venue, p_id: pendingId,
      });
      expect(readCost.error?.code).toBe("42501");
      expect(readCost.error?.message).toMatch(/_DENIED$/);

      expect(mutableRowCounts(seeded)).toEqual(before);
      const afterStatuses = ownerQuery(`
        select id || ':' || status || ':' || undo_state from public.agent_proposals
        where id in (${sqlLiteral(pendingId)}, ${sqlLiteral(executedId)}) order by id`);
      expect(afterStatuses).toEqual(beforeStatuses);
    } finally {
      expect((await seeded.cleanup()).kind).toBe("retained");
    }
  }, 30_000);

  // The database reads behind stock_list, bottles_list and bottle_history, made as the viewer. The app
  // routes in front of them are not run here: live-suite admission does not allow the modules they import,
  // so agent-stock.test.ts covers the routes with a synthetic database client.
  test("the agent reads the stock summary, one package's bottles and a bottle's history in its own venue only", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded, markCommitted) => {
      const business = seeded.ids.businesses.a;
      const { a1, a2 } = seeded.ids.venues;
      const { approvalId, packageId } = seeded.ids.catalog;
      const operator = await signIn(seeded, "a1Cost");
      const first = await receiveTwo(operator, { business, venue: a1, approvalId, packageId });
      markCommitted();
      raiseGrantFlags(seeded, "a1Cost", a1, ["can_service"]);
      const { lotId, bottleIds: [bottleId] } = await trackBottles(operator, { business, venue: a1, receiptId: first });

      // The same wine in stock at A2, so an empty answer there means refused, not empty. Arranged after
      // the first receipt: from then on cleanup keeps the run's rows, this approval included.
      const otherApprovalId = freshId(seeded.runId, "approval-a2");
      ownerSql(`insert into public.pilot_catalog_approvals (id, package_id, business_id, venue_id, source_system, source_ref, approved_by)
        values (${[otherApprovalId, packageId, business, a2, "synthetic", `agent viewer a2 ${seeded.runId}`, seeded.actors.a1Cost.id].map(sqlLiteral).join(", ")});`);
      insertBusinessGrant(seeded, { actor: "a1Cost", businessId: business, role: "owner", canReceive: true, canService: true, grantedBy: "a1Cost" });
      const second = await receiveTwo(operator, { business, venue: a2, approvalId: otherApprovalId, packageId });
      const other = await trackBottles(operator, { business, venue: a2, receiptId: second });

      // The operator opens one bottle through the real command, so its history has an event.
      const operatorScope = { actorId: actorIdOf(seeded, "a1Cost"), tenantId: business, venueId: a1 };
      const operatorUserId = seeded.actors.a1Cost.id;
      const sealed = await readBottleHistory(operator as unknown as ReceivingDb, operatorUserId, operatorScope, bottleId);
      const operationKey = randomUUID();
      await commitPhysicalRequest(operator as unknown as ReceivingDb, {
        version: 1, action: "service", actorUserId: operatorUserId, scope: operatorScope, operationKey,
        command: createServiceCommand(sealed.bottle, operatorScope, { kind: "open", operationKey, preservationMethod: "none" }),
      });

      const before = mutableRowSnapshot(seeded);
      const viewer = await signIn(seeded, "agent");
      const summary = await viewer.rpc("pilot_stock_summary", { p_business_id: business, p_venue_id: a1, p_after: null, p_limit: 100 });
      expect(summary.error).toBeNull();
      const rows = (summary.data as { rows: { kind: string; lot_id: string; package_count?: number; bottles?: number; bottle_id?: string }[] }).rows
        .filter((row) => row.lot_id === lotId);
      // One sealed bottle left in the lot; the sealed group is that same bottle, not another one.
      expect(rows.map((row) => [row.kind, row.package_count ?? row.bottles ?? row.bottle_id])).toEqual([["lot", 1], ["open", bottleId], ["group", 1]]);
      expect(JSON.stringify(summary.data)).not.toMatch(/cost/i);

      const bottles = await viewer.from("pilot_stock_bottles").select(BOTTLE_COLUMNS)
        .eq("owner_tenant_id", business).eq("venue_id", a1).eq("package_id", packageId).order("bottle_id");
      expect(bottles.error).toBeNull();
      const bottleRows = (bottles.data ?? []) as unknown as Record<string, unknown>[];
      expect(bottleRows.map((row) => row.status).sort()).toEqual(["open", "sealed"]);
      for (const row of bottleRows) expect(Object.keys(row).sort()).toEqual(BOTTLE_COLUMNS.split(",").sort());

      const viewerScope = { actorId: actorIdOf(seeded, "agent"), tenantId: business, venueId: a1 };
      const viewerDb = viewer as unknown as ReceivingDb;
      const history = await readBottleHistory(viewerDb, seeded.actors.agent.id, viewerScope, bottleId);
      const command = findReadCommand("bottle_history");
      const shown = command?.interpret(200, history, { businessId: business, venueId: a1, bottleId } as never);
      expect(shown).toMatchObject({ kind: "ok", data: { bottle: { bottleId, status: "open" }, events: [{ kind: "open", after: { status: "open" } }] } });
      for (const actor of [operatorScope.actorId, viewerScope.actorId, operatorUserId]) expect(JSON.stringify(shown)).not.toContain(actor);

      // A2 of the same business holds stock: the owner connection and the operator both see it.
      const stockAtA2 = { p_business_id: business, p_venue_id: a2, p_after: null, p_limit: 100 };
      const historyAtA2 = (actorId: string) => ({ p_actor_id: actorId, p_tenant_id: business, p_venue_id: a2, p_bottle_id: other.bottleIds[0] });
      const bottlesAtA2 = (client: SupabaseClient) => client.from("pilot_stock_bottles").select(BOTTLE_COLUMNS)
        .eq("owner_tenant_id", business).eq("venue_id", a2);
      expect(ownerQuery(`select count(*) from public.physical_bottles where venue_id = ${sqlLiteral(a2)} and not retired`)).toEqual(["2"]);
      const operatorSummary = await operator.rpc("pilot_stock_summary", stockAtA2);
      expect(operatorSummary.error).toBeNull();
      expect((operatorSummary.data as { rows: { kind: string }[] }).rows.map((row) => row.kind)).toEqual(["lot", "group"]);
      expect((await bottlesAtA2(operator)).data).toHaveLength(2);
      expect((await operator.rpc("pilot_read_bottle_history", historyAtA2(operatorScope.actorId))).error).toBeNull();

      // The viewer gets none of it.
      const elsewhere = await viewer.rpc("pilot_stock_summary", stockAtA2);
      expect(elsewhere.error).toBeNull();
      expect(elsewhere.data).toMatchObject({ rows: [], total: 0 });
      const hidden = await bottlesAtA2(viewer);
      expect(hidden.error).toBeNull();
      expect(hidden.data).toEqual([]);
      const refused = await viewer.rpc("pilot_read_bottle_history", historyAtA2(viewerScope.actorId));
      expect(refused.data ?? null).toBeNull();
      expect(refused.error).toMatchObject({ code: "42501", message: "BOTTLE_HISTORY_DENIED" });
      expect(mutableRowSnapshot(seeded)).toEqual(before);
    });
  }, 60_000);

  test("the agent can begin, complete and forget its own conversation, and no stock, fact, draft or proposal row changes", async () => {
    const business = fixture.ids.businesses.a;
    const venue = fixture.ids.venues.a1;
    const before = mutableRowSnapshot();
    const id = randomUUID();
    const begin = (turn: number, startKey: string | null) => agent.rpc("pilot_agent_conversation_begin", {
      p_business_id: business, p_venue_id: venue, p_conversation_id: id, p_start_key: startKey,
      p_turn: turn, p_request_hash: hash(turn), p_person_text: `Synthetic agent question ${turn}`,
    });

    const first = await begin(1, randomUUID());
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ outcome: "admitted", readmitted: false, conversationId: id, turn: 1, lastTurn: 1 });

    const complete = await agent.rpc("pilot_agent_conversation_complete", {
      p_business_id: business, p_venue_id: venue, p_conversation_id: id, p_turn: 1, p_request_hash: hash(1),
      p_status: "answered", p_reply_text: "Synthetic agent reply 1", p_result_kind: "answer", p_proposal_id: null,
    });
    expect(complete.error).toBeNull();
    expect(complete.data).toEqual({ conversationId: id, turn: 1, status: "answered" });

    const second = await begin(2, null);
    expect(second.error).toBeNull();
    expect(second.data).toMatchObject({ outcome: "admitted", turn: 2, lastTurn: 2 });

    const own = await agent.from("agent_conversations").select("id,last_turn").eq("id", id);
    expect(own.error).toBeNull();
    expect(own.data).toEqual([{ id, last_turn: 2 }]);

    const forget = await agent.rpc("pilot_agent_conversation_forget", { p_business_id: business, p_venue_id: venue, p_conversation_id: id });
    expect(forget.error).toBeNull();
    expect(forget.data).toEqual({ forgotten: true });
    expect(ownerQuery(`select count(*) from public.agent_conversations where id = ${sqlLiteral(id)}`)).toEqual(["0"]);
    expect(ownerQuery(`select count(*) from public.agent_conversation_turns where conversation_id = ${sqlLiteral(id)}`)).toEqual(["0"]);
    expect(mutableRowSnapshot()).toEqual(before);
  }, 30_000);

  test("the agent is refused for another actor's conversation, another venue and another business", async () => {
    const business = fixture.ids.businesses.a;
    const venue = fixture.ids.venues.a1;
    const person = (await fixture.createJwtClient("a1")).client;
    const theirs = randomUUID();
    const started = await person.rpc("pilot_agent_conversation_begin", {
      p_business_id: business, p_venue_id: venue, p_conversation_id: theirs, p_start_key: randomUUID(),
      p_turn: 1, p_request_hash: hash(1), p_person_text: "Synthetic person question 1",
    });
    expect(started.error).toBeNull();
    expect(started.data).toMatchObject({ outcome: "admitted", conversationId: theirs });
    const theirRows = () => ownerQuery(`
      select c.last_turn || ':' || t.turn || ':' || t.status || ':' || t.request_hash from public.agent_conversations c
      join public.agent_conversation_turns t on t.conversation_id = c.id where c.id = ${sqlLiteral(theirs)} order by t.turn`);
    const theirsBefore = theirRows();
    expect(theirsBefore).toEqual([`1:1:pending:${hash(1)}`]);
    const before = mutableRowSnapshot();

    // Another actor's conversation in the agent's own venue: unavailable, and nothing of theirs changes.
    for (const startKey of [randomUUID(), null]) {
      const turn = startKey ? 1 : 2;
      const begin = await agent.rpc("pilot_agent_conversation_begin", {
        p_business_id: business, p_venue_id: venue, p_conversation_id: theirs, p_start_key: startKey,
        p_turn: turn, p_request_hash: hash(turn), p_person_text: "Synthetic agent intrusion",
      });
      expect(begin.data ?? null).toBeNull();
      expect(begin.error?.code).toBe("42501");
      expect(begin.error?.message).toBe("AGENT_CONVERSATION_UNAVAILABLE");
    }
    const complete = await agent.rpc("pilot_agent_conversation_complete", {
      p_business_id: business, p_venue_id: venue, p_conversation_id: theirs, p_turn: 1, p_request_hash: hash(1),
      p_status: "answered", p_reply_text: "Synthetic agent intrusion", p_result_kind: "answer", p_proposal_id: null,
    });
    expect(complete.error?.code).toBe("42501");
    expect(complete.error?.message).toBe("AGENT_CONVERSATION_UNAVAILABLE");
    const forget = await agent.rpc("pilot_agent_conversation_forget", { p_business_id: business, p_venue_id: venue, p_conversation_id: theirs });
    expect(forget.error).toBeNull();
    expect(forget.data).toEqual({ forgotten: false });
    const read = await agent.from("agent_conversations").select("id").eq("id", theirs);
    expect(read.error).toBeNull();
    expect(read.data).toEqual([]);
    expect(theirRows()).toEqual(theirsBefore);

    // Another venue of the same business, and a venue of another business: refused before any row is read or written.
    const ownId = randomUUID();
    for (const [otherBusiness, otherVenue] of [[business, fixture.ids.venues.a2], [fixture.ids.businesses.b, fixture.ids.venues.b1]]) {
      const begin = await agent.rpc("pilot_agent_conversation_begin", {
        p_business_id: otherBusiness, p_venue_id: otherVenue, p_conversation_id: ownId, p_start_key: randomUUID(),
        p_turn: 1, p_request_hash: hash(1), p_person_text: "Synthetic agent question elsewhere",
      });
      expect(begin.error?.code, otherVenue).toBe("42501");
      expect(begin.error?.message, otherVenue).toMatch(/_DENIED$/);
      const completeElsewhere = await agent.rpc("pilot_agent_conversation_complete", {
        p_business_id: otherBusiness, p_venue_id: otherVenue, p_conversation_id: theirs, p_turn: 1, p_request_hash: hash(1),
        p_status: "answered", p_reply_text: "Synthetic agent intrusion", p_result_kind: "answer", p_proposal_id: null,
      });
      expect(completeElsewhere.error?.code, otherVenue).toBe("42501");
      expect(completeElsewhere.error?.message, otherVenue).toMatch(/_DENIED$/);
      const forgetElsewhere = await agent.rpc("pilot_agent_conversation_forget", {
        p_business_id: otherBusiness, p_venue_id: otherVenue, p_conversation_id: theirs,
      });
      expect(forgetElsewhere.error?.code, otherVenue).toBe("42501");
      expect(forgetElsewhere.error?.message, otherVenue).toMatch(/_DENIED$/);
    }
    expect(ownerQuery(`select count(*) from public.agent_conversations where auth_user_id = ${sqlLiteral(fixture.actors.agent.id)}`)).toEqual(["0"]);
    expect(theirRows()).toEqual(theirsBefore);
    expect(mutableRowSnapshot()).toEqual(before);
  }, 30_000);
});

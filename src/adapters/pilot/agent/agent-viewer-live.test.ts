// @vitest-environment node
//
// Live denial tests for the agent viewer: the separate actor the CLI and MCP
// sign in as. It holds one A1 grant with catalog visibility only. These tests
// call the database directly as that actor through PostgREST, the way a
// leaked agent session could, and require every stock-changing function and
// every table write to refuse it, with the stock ledger left unchanged.
//
// Gated behind RUN_PILOT_FRESH_LIVE_TESTS=1 like pilot-fresh-live.test.ts; it
// needs the bootstrapped local stack and the FRESH_CANDIDATE_* variables
// documented in src/test/fixtures/pilot-fresh.ts.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { loadFreshRuntimeEnv } from "@/test/fixtures/pilot-fresh-env";

const runLive = process.env.RUN_PILOT_FRESH_LIVE_TESTS === "1";

/**
 * Every public `pilot_*` function `authenticated` may execute that is not
 * read-only. A new one fails the pin below until it gets a denial case here.
 */
const PILOT_WRITERS = [
  "pilot_assert_wine_facts", "pilot_begin_count", "pilot_commit_collection", "pilot_commit_count",
  "pilot_commit_physical_service", "pilot_commit_pos", "pilot_commit_pos_import", "pilot_commit_pos_mapping",
  "pilot_commit_prepared_receiving_cost", "pilot_commit_receipt", "pilot_commit_venue_place",
  "pilot_materialize_bottles", "pilot_read_receiving_cost_draft", "pilot_write_receiving_cost_draft",
] as const;

let fixture: PilotFreshFixture;
let agent: SupabaseClient;

function ownerQuery(sql: string): string[] {
  const runtime = loadFreshRuntimeEnv();
  return execFileSync("psql", [runtime.dbUrl, "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).split("\n").filter(Boolean);
}

function ledgerCount(): number {
  return Number(ownerQuery(`select count(*) from public.stock_operations where owner_tenant_id = '${fixture.ids.businesses.a}'`)[0]);
}

/** Arguments shaped well enough to get past each function's input checks. */
function writerCall(name: (typeof PILOT_WRITERS)[number]): Record<string, unknown> {
  const business = fixture.ids.businesses.a;
  const venue = fixture.ids.venues.a1;
  const physical = { p_tenant_id: business, p_venue_id: venue, p_operation_key: randomUUID(), p_command: {} };
  switch (name) {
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
    default:
      return physical;
  }
}

describe.skipIf(!runLive).sequential("agent viewer cannot change pilot stock through the database", () => {
  beforeAll(async () => {
    fixture = await createPilotFreshFixture();
    agent = (await fixture.createJwtClient("agent")).client;
  }, 30_000);

  afterAll(async () => {
    if (fixture) expect((await fixture.cleanup()).kind).toBe("removed");
  }, 30_000);

  test("the pinned writer list matches every non-read-only pilot function authenticated can execute", () => {
    const executable = ownerQuery(`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like 'pilot\\_%' and p.prokind = 'f' and p.provolatile = 'v'
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')
      order by 1`);
    expect(executable).toEqual([...PILOT_WRITERS].sort());
  });

  // stock_adjustments (0063) is the legacy restaurant-scoped table, outside the
  // pilot ledger; its RLS write policies are the legacy ACL work's business.
  test("authenticated holds no direct write privilege on any pilot, stock or scope table", () => {
    const writable = ownerQuery(`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p', 'v')
        and (c.relname like 'pilot\\_%' or c.relname like 'stock\\_%' or c.relname like 'physical\\_%'
          or c.relname like 'receipt\\_%' or c.relname like 'custody\\_%'
          or c.relname in ('actors', 'tenants', 'businesses', 'venues', 'scope_grants', 'operating_groups'))
        and c.relname <> 'stock_adjustments'
        and (has_table_privilege('authenticated', c.oid, 'INSERT') or has_table_privilege('authenticated', c.oid, 'UPDATE')
          or has_table_privilege('authenticated', c.oid, 'DELETE') or has_table_privilege('authenticated', c.oid, 'TRUNCATE'))
      order by 1`);
    expect(writable).toEqual([]);
  });

  test("the agent reads its venue and sees no write capability", async () => {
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

  test.each(PILOT_WRITERS)("%s refuses the agent with a permission error", async (name) => {
    const before = ledgerCount();
    const result = await agent.rpc(name, writerCall(name));
    expect(result.data ?? null).toBeNull();
    expect(result.error?.code).toBe("42501");
    expect(result.error?.message).toMatch(/_DENIED$/);
    expect(ledgerCount()).toBe(before);
  });

  test("direct inserts and a self-granted capability are refused", async () => {
    for (const table of ["stock_operations", "scope_grants", "pilot_catalog_approvals", "venues"]) {
      const insert = await agent.from(table).insert({});
      expect(insert.error?.code, table).toBe("42501");
    }
    const escalate = await agent.from("scope_grants").update({ can_receive: true }).eq("venue_id", fixture.ids.venues.a1).select();
    expect(escalate.error?.code).toBe("42501");
    expect(ledgerCount()).toBe(0);
  });
});

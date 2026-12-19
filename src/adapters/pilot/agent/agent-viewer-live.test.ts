// @vitest-environment node
//
// Live denial tests for the agent viewer: the separate actor the CLI and MCP
// sign in as. It holds one A1 grant with catalog visibility only and zero
// legacy memberships. These tests call the database directly as that actor
// through PostgREST, the way a leaked agent session could, and require every
// stock-changing function, every table write, cost projections, and
// cross-tenant reads to refuse it, with the stock ledger left unchanged.
//
// Runs only through `pnpm verify:phase <this file>`, which verifies the local
// stack and hands over the live variables with its marker; live variables
// handed over any other way fail the file at load (see
// scripts/local/live-verification.mjs).
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPilotFreshFixture, type PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import { liveRunRequested, loadFreshRuntimeEnv, ownerTargetFor, type VerifiedRuntime } from "@/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

const runLive = liveRunRequested();

/**
 * Every public `pilot_*` function/procedure `authenticated` may execute that is
 * not read-only. A new one fails the pin below until it gets a denial case here.
 */
const PILOT_WRITERS = [
  "pilot_agent_confirm", "pilot_agent_propose", "pilot_agent_read_proposal_cost", "pilot_agent_reject",
  "pilot_agent_undo", "pilot_assert_wine_facts", "pilot_begin_count", "pilot_commit_collection", "pilot_commit_count",
  "pilot_commit_physical_service", "pilot_commit_pos", "pilot_commit_pos_import", "pilot_commit_pos_mapping",
  "pilot_commit_prepared_receiving_cost", "pilot_commit_receipt", "pilot_commit_venue_place",
  "pilot_materialize_bottles", "pilot_read_receiving_cost_draft", "pilot_write_receiving_cost_draft",
] as const;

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
    default:
      return physical;
  }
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
    const executable = ownerQuery(`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like 'pilot\\_%' and p.prokind in ('f', 'p') and p.provolatile = 'v'
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')
      order by 1`);
    expect(executable).toEqual([...PILOT_WRITERS].sort());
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
    expect(result.error?.message).toMatch(/_DENIED$/);
    expect(mutableRowCounts()).toEqual(before);
  });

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
});

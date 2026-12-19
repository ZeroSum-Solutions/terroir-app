// Pure, ungated unit tests for src/test/fixtures/pilot-fresh-cleanup-sql.ts.
// String assertions over the generated SQL only — no psql, no network. The
// live behaviour these encode is exercised by pilot-fresh-live.test.ts behind
// RUN_PILOT_FRESH_LIVE_TESTS=1.
import { describe, expect, it } from "vitest";

import {
  LEDGER_RETAINED_MARKER,
  buildCleanupSql,
  buildSignupCleanupSql,
  retainedLedgerOutcome,
  signupRestaurantName,
} from "./pilot-fresh-cleanup-sql";
import type { Actor, PilotFreshActorName } from "./pilot-fresh-env";
import { buildProvisioningSql } from "./pilot-fresh-sql";

const ACTOR_NAMES: PilotFreshActorName[] = ["a1", "a1Cost", "a2", "b1", "revoked", "noGrant", "agent"];

function ids() {
  return buildProvisioningSql("run-cleanup-1", ACTOR_NAMES, Object.fromEntries(
    ACTOR_NAMES.map((name, index) => [name, {
      id: `00000000-0000-4000-8000-00000000000${index}`,
      email: `${name}@example.test`,
      password: "unused",
    }]),
  ) as Record<PilotFreshActorName, Actor>, { restaurantId: "00000000-0000-4000-9000-000000000006", restaurantName: "Pilot Fresh run-cleanup-1 agent" }).ids;
}

/** Every 0153 table a committed receive or correction writes rows into, and 0170's events. */
const LEDGER_TABLES = [
  "agent_proposal_events",
  "custody_locations",
  "receipt_line_dispositions",
  "receipt_lines",
  "receipt_money_components",
  "receipts",
  "stock_accounts",
  "stock_balances",
  "stock_lots",
  "stock_movements",
  "stock_operations",
  "stock_postings",
];

describe("buildCleanupSql ledger-retention guard", () => {
  it("counts every 0153 table a committed receive writes, scoped to this run's tenants", () => {
    const provisioned = ids();
    const sql = buildCleanupSql(provisioned);
    for (const table of LEDGER_TABLES) {
      const column = table === "custody_locations" ? "tenant_id" : "owner_tenant_id";
      expect(sql).toContain(`SELECT '${table}' AS name, count(*) AS n FROM public.${table}`);
      expect(sql).toContain(
        `WHERE ${column} IN ('${provisioned.businesses.a}', '${provisioned.businesses.b}')`,
      );
    }
  });

  it("scopes the ledger count by ownership, never by the f153a000 id prefix", () => {
    // pilot_commit_receipt mints its own gen_random_uuid() ids, so the
    // namespace LIKE the post-delete check uses would find none of the rows the
    // run is responsible for. The guard matches on the tenant ids instead.
    const sql = buildCleanupSql(ids());
    const guard = sql.slice(0, sql.indexOf("DELETE FROM public.scope_grants"));
    expect(guard).not.toContain("LIKE 'f153a000-%'");
    expect(guard).toContain("WHERE owner_tenant_id IN (");
  });

  it("runs the guard before the first delete, so a retained run reports counts not an FK error", () => {
    const sql = buildCleanupSql(ids());
    expect(sql.indexOf(LEDGER_RETAINED_MARKER))
      .toBeLessThan(sql.indexOf("DELETE FROM public.scope_grants"));
  });

  it("names the immutability rule in the error it raises", () => {
    expect(buildCleanupSql(ids()))
      .toContain(`${LEDGER_RETAINED_MARKER}: 0153 history is immutable for every role`);
  });

  it("never disables a trigger or switches session_replication_role", () => {
    const sql = buildCleanupSql(ids());
    expect(sql).not.toMatch(/DISABLE TRIGGER/i);
    expect(sql).not.toMatch(/session_replication_role/i);
  });
});

describe("buildCleanupSql deletes", () => {
  it("deletes the approval before the venues it restricts", () => {
    const sql = buildCleanupSql(ids());
    expect(sql.indexOf("DELETE FROM public.pilot_catalog_approvals"))
      .toBeLessThan(sql.indexOf("DELETE FROM public.venues"));
  });

  it("deletes the catalog chain children before their parents", () => {
    const sql = buildCleanupSql(ids());
    const order = [
      "public.pilot_approval_costs",
      "public.pilot_catalog_approvals",
      "public.pilot_packages",
      "public.pilot_releases",
      "public.pilot_wines",
      "public.pilot_producers",
    ].map((table) => sql.indexOf(`DELETE FROM ${table}`));
    expect(order).toEqual([...order].sort((left, right) => left - right));
    expect(order.every((index) => index >= 0)).toBe(true);
  });

  it("verifies only this run's own ids, so rows an earlier committed run retained cannot fail a later run", () => {
    const run = ids();
    const sql = buildCleanupSql(run);
    const verify = sql.slice(sql.indexOf("DO $cleanup_verify$"));
    // The namespace-wide count was the failure: a committed receipt leaves immutable
    // f153a000 rows behind, and every later non-committing cleanup then raised
    // FRESH_CLEANUP_INCOMPLETE on the shared stack.
    expect(verify).not.toContain("LIKE 'f153a000-%'");
    expect(verify).toContain(`public.pilot_catalog_approvals WHERE id = '${run.catalog.approvalId}'`);
    expect(verify).toContain(`public.pilot_approval_costs WHERE approval_id = '${run.catalog.approvalId}'`);
    for (const table of ["pilot_producers", "pilot_wines", "pilot_releases", "pilot_packages"]) {
      expect(verify).toContain(`public.${table} WHERE id = '`);
    }
    for (const id of [...Object.values(run.actorRowIds), run.venues.a1, run.businesses.a, run.groupId]) {
      expect(verify).toContain(`'${id}'`);
    }
    expect(verify).toContain("public.scope_grants WHERE actor_id IN (");
  });
});

describe("retainedLedgerOutcome", () => {
  it("reads the guard's table counts out of a psql failure", () => {
    const outcome = retainedLedgerOutcome(new Error(
      "Fresh pilot fixture owner-role provisioning failed: psql:provision.sql:12: ERROR:  "
        + `${LEDGER_RETAINED_MARKER}: 0153 history is immutable for every role; these rows stay: `
        + "receipts=1, stock_operations=1\nCONTEXT: PL/pgSQL function",
    ));
    expect(outcome).toEqual({
      kind: "retained",
      detail: expect.stringContaining("receipts=1, stock_operations=1"),
    });
  });

  it("keeps only the marker line, not the surrounding diagnostic", () => {
    const outcome = retainedLedgerOutcome(new Error(
      `first line\n${LEDGER_RETAINED_MARKER}: rows stay: receipts=1\ntrailing noise`,
    ));
    expect(outcome?.detail).toBe(`${LEDGER_RETAINED_MARKER}: rows stay: receipts=1`);
  });

  it("does not claim retention for any other failure", () => {
    expect(retainedLedgerOutcome(new Error("OWNER_ROLE_MISMATCH: nobody"))).toBeNull();
    expect(retainedLedgerOutcome(new Error("FRESH_CLEANUP_INCOMPLETE: 2 row(s) remain"))).toBeNull();
    expect(retainedLedgerOutcome("not an error")).toBeNull();
  });
});

describe("buildSignupCleanupSql", () => {
  // handle_new_user() gives every fixture signup a restaurant, an owner
  // membership and seven reason codes; deleting the Auth user removes only the
  // membership. These pin the statements that take the rest with it.
  const signups = [
    { userId: "00000000-0000-4000-8000-000000000001", restaurantId: "00000000-0000-4000-8000-0000000000a1", restaurantName: signupRestaurantName("run-s", "a1") },
    { userId: "00000000-0000-4000-8000-000000000002", restaurantId: "00000000-0000-4000-8000-0000000000a2", restaurantName: signupRestaurantName("run-s", "a1Cost") },
  ];

  it("names each signup's restaurant after the run and the actor", () => {
    expect(signupRestaurantName("run-s", "a1Cost")).toBe("Pilot Fresh run-s a1Cost");
  });

  it("deletes exactly the captured restaurant ids under their names, and never one another user belongs to", () => {
    const sql = buildSignupCleanupSql(signups);
    const deletes = sql.split("\n").filter((line) => line.startsWith("DELETE FROM"));
    expect(deletes).toEqual(["DELETE FROM public.restaurants r"]);
    const statement = sql.slice(0, sql.indexOf("DO $signup_verify$"));
    expect(statement).toContain("WHERE (r.id, r.name) IN (");
    expect(statement).toContain("('00000000-0000-4000-8000-0000000000a1'::uuid, 'Pilot Fresh run-s a1')");
    expect(statement).toContain("('00000000-0000-4000-8000-0000000000a2'::uuid, 'Pilot Fresh run-s a1Cost')");
    expect(statement).toContain("other.user_id NOT IN ('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8000-000000000002'::uuid)");
    expect(statement).not.toContain("memberships m");
    expect(sql).not.toMatch(/LIKE|ILIKE|~/);
  });

  it("fails the transaction if a captured restaurant, a reason code or a missed signup restaurant is left", () => {
    const sql = buildSignupCleanupSql(signups);
    const verify = sql.slice(sql.indexOf("DO $signup_verify$"));
    expect(verify).toContain("FROM public.restaurants WHERE id IN ('00000000-0000-4000-8000-0000000000a1'::uuid, '00000000-0000-4000-8000-0000000000a2'::uuid)");
    expect(verify).toContain("FROM public.reason_codes WHERE restaurant_id IN ('00000000-0000-4000-8000-0000000000a1'::uuid, '00000000-0000-4000-8000-0000000000a2'::uuid)");
    expect(verify).toContain("FROM public.memberships m JOIN public.restaurants r");
    expect(verify).toContain("('00000000-0000-4000-8000-000000000001'::uuid, 'Pilot Fresh run-s a1')");
    expect(verify).toContain("RAISE EXCEPTION 'FRESH_SIGNUP_CLEANUP_INCOMPLETE");
  });

  it("refuses an empty signup list rather than building a predicate over nothing", () => {
    expect(() => buildSignupCleanupSql([])).toThrow(/at least one signup/);
  });
});

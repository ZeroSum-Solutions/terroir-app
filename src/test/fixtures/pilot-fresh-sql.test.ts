// Pure, ungated unit tests for src/test/fixtures/pilot-fresh-sql.ts's
// provisioning builder. String assertions over the generated SQL only — no
// psql, no network. Cleanup SQL is covered by ./pilot-fresh-cleanup-sql.test.ts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FRESH_ID_PREFIX, freshId } from "./pilot-fresh-env";
import type { Actor, PilotFreshActorName } from "./pilot-fresh-env";
import * as ownerSqlModule from "./pilot-fresh-sql";
import { buildProvisioningSql, ownerTransactionScript, runOwnerQuery, runOwnerSql, runOwnerTransaction } from "./pilot-fresh-sql";
import { recordUndo, readJournal, undoTransaction } from "../../../scripts/local/live-journal.mjs";
import { clusterGuardSql } from "../../../scripts/local/live-verification.mjs";

const ACTOR_NAMES: PilotFreshActorName[] = ["a1", "a1Cost", "a2", "b1", "revoked", "noGrant", "agent"];

function fakeActors(): Record<PilotFreshActorName, Actor> {
  return Object.fromEntries(ACTOR_NAMES.map((name, index) => [name, {
    id: `00000000-0000-4000-8000-00000000000${index}`,
    email: `${name}@example.test`,
    password: "unused",
  }])) as Record<PilotFreshActorName, Actor>;
}

function provision() {
  return buildProvisioningSql("run-sql-1", ACTOR_NAMES, fakeActors(), {
    restaurantId: "00000000-0000-4000-9000-000000000006", restaurantName: "Pilot Fresh run-sql-1 agent",
  });
}

/** The grant row a `VALUES (...)` tuple describes, keyed by its grant id. */
function grantTuple(sql: string, grantId: string): string {
  const line = sql.split("\n").find((candidate) => candidate.includes(`'${grantId}'`));
  if (line === undefined) throw new Error(`no grant tuple for ${grantId}`);
  return line;
}

describe("buildProvisioningSql", () => {
  it("names the 0153 capability columns the ledger rechecks", () => {
    // 0153:4-6 adds them, defaulting to false; 0153:551 requires can_receive on
    // the SAME grant, so a fixture that omits the column grants nothing.
    expect(provision().sql).toContain(
      "can_view_catalog, view_cost, can_receive, can_correct, enter_cost,",
    );
  });

  it("gives the receiving operator can_receive and no cost rights at all", () => {
    const { ids, sql } = provision();
    const tuple = grantTuple(sql, freshId("run-sql-1", "grant-a1"));
    // role, can_view_catalog, view_cost, can_receive, can_correct, enter_cost
    expect(tuple).toContain("'staff', true, false, true, false, false");
    expect(tuple).toContain(`'${ids.venues.a1}'`);
  });

  it("gives the owner cost entry, cost visibility and correction on one grant", () => {
    const tuple = grantTuple(provision().sql, freshId("run-sql-1", "grant-a1cost"));
    expect(tuple).toContain("'owner', true, true, true, true, true");
  });

  it("leaves the scope-separation actors unable to receive", () => {
    const { sql } = provision();
    for (const label of ["grant-a2", "grant-b1"]) {
      const tuple = grantTuple(sql, freshId("run-sql-1", label));
      expect(tuple).toMatch(/'(staff|owner)', true, (true|false), false, false, false/);
    }
  });

  it("gives the agent viewer its own A1 grant with catalog visibility only and strips its legacy owner membership", () => {
    const { ids, sql } = provision();
    const tuple = grantTuple(sql, freshId("run-sql-1", "grant-agent"));
    // role, can_view_catalog, view_cost, can_receive, can_correct, enter_cost;
    // the later capability columns are omitted and default to false.
    expect(tuple).toContain("'staff', true, false, false, false, false");
    expect(tuple).toContain(`'${ids.venues.a1}'`);
    // Only the captured signup restaurant, by id and name, and only while it is exclusive.
    expect(sql).toContain("DELETE FROM public.restaurants WHERE id = '00000000-0000-4000-9000-000000000006'::uuid AND name = 'Pilot Fresh run-sql-1 agent';");
    expect(sql).not.toMatch(/DELETE FROM public\.restaurants\s+WHERE id IN/);
    for (const code of ["AGENT_UNEXPECTED_MEMBERSHIP", "AGENT_SIGNUP_SHARED", "AGENT_SIGNUP_MISSING", "AGENT_LEGACY_MEMBERSHIP_REMAINS"]) {
      expect(sql).toContain(code);
    }
  });

  it("provisions the approved product the receiving journey searches for", () => {
    const { ids, sql } = provision();
    expect(sql).toContain("INSERT INTO public.pilot_producers");
    expect(sql).toContain("INSERT INTO public.pilot_wines");
    expect(sql).toContain("INSERT INTO public.pilot_releases");
    expect(sql).toContain("INSERT INTO public.pilot_packages");
    expect(sql).toContain("INSERT INTO public.pilot_catalog_approvals");
    expect(sql).toContain("INSERT INTO public.pilot_approval_costs");
    expect(sql).toContain("'Foucault'");
    expect(sql).toContain("'Clos Rougeard'");
    expect(sql).toContain("'year', 2019");
    expect(sql).toContain("'bottle', 750");
    // Approved into business A / venue A1 — the only scope a1 can resolve.
    expect(sql).toContain(
      `('${ids.catalog.approvalId}', '${ids.catalog.packageId}', '${ids.businesses.a}', '${ids.venues.a1}'`,
    );
  });

  it("keeps every provisioned id inside the f153a000 namespace", () => {
    const { ids } = provision();
    for (const id of Object.values(ids.catalog)) {
      expect(id.startsWith(`${FRESH_ID_PREFIX}-`)).toBe(true);
    }
  });
});

describe("runOwnerTransaction", () => {
  const target = { dbUrl: "postgresql://owner@127.0.0.1:1/none", ownerRole: "postgres", systemIdentifier: "7400000000000000001" };
  const guard = clusterGuardSql(target.systemIdentifier);
  it("refuses, before it connects, anything but one transaction that opens with the verified cluster's guard", () => {
    for (const script of [
      "SELECT 1;",
      `BEGIN;\nSELECT 1;\nCOMMIT;`,
      `BEGIN;\n${clusterGuardSql("7400000000000000002")}\nSELECT 1;\nCOMMIT;`,
      `BEGIN;\n${guard}\nSELECT 1;`,
      `BEGIN;\n${guard}\nCOMMIT;\nBEGIN;\nSELECT 1;\nCOMMIT;`,
      `BEGIN;\n${guard}\nSELECT 1;\n  rollback ;\nSELECT 2;\nCOMMIT;`,
      `BEGIN;\n${guard}\nSELECT 1;\nEND;\nSELECT 2;\nCOMMIT;`,
    ]) {
      expect(() => runOwnerTransaction(target, script), script.slice(0, 40)).toThrow(/^REFUSING: an owner transaction must be one BEGIN/);
    }
  });

  it("accepts the journal's own replay transaction, DO blocks and all, inside the owner guards", () => {
    const home = mkdtempSync(join(tmpdir(), "owner-transaction-"));
    try {
      const runId = "mjabc123-0123456789ab";
      recordUndo(home, target.systemIdentifier, {
        kind: "grant_flags", runId, grantId: freshId(runId, "grant-a1"), prior: { can_count: false }, changed: { can_count: true },
      });
      const replay = undoTransaction(readJournal(home).map(({ entry }: { entry: unknown }) => entry), target.systemIdentifier);
      const script = ownerTransactionScript(target, replay);
      const order = ["\\set ON_ERROR_STOP on\nBEGIN;", "DO $cluster_guard$", "DO $owner_guard$", "DO $undo$", "LIVE_JOURNAL_OUTCOME", "COMMIT;"];
      const at = order.map((part) => script.indexOf(part));
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      expect(script.match(/^COMMIT;$/gm)).toHaveLength(1);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});


describe("psql meta-commands in an owner body", () => {
  // Port 1 on loopback: a body that got past the check would fail to connect instead.
  const target = { dbUrl: "postgresql://owner@127.0.0.1:1/none", ownerRole: "postgres", systemIdentifier: "7400000000000000001" };
  const guard = clusterGuardSql(target.systemIdentifier);
  const META = /^REFUSING: an owner SQL body has a line that starts with a backslash \(a psql meta-command\); nothing was run\.$/;

  it("refuses a body with a line that starts with a backslash, before the script file is written", () => {
    for (const body of ["\\! echo probe", "SELECT 1;\n  \\i other.sql", "SELECT 1;\n\t\\set ON_ERROR_STOP off\nSELECT 2;"]) {
      expect(() => runOwnerSql(target, body), body).toThrow(META);
      expect(() => runOwnerQuery(target, body), body).toThrow(META);
    }
    expect(() => runOwnerTransaction(target, `BEGIN;\n${guard}\n\\! echo probe\nCOMMIT;`)).toThrow(META);
  });

  it("leaves a backslash that is not the first character of a line to the body", () => {
    const check = (ownerSqlModule as Record<string, unknown>).assertNoMetaCommandLine as ((body: string) => void) | undefined;
    expect(check).toBeTypeOf("function");
    expect(() => check!("select 1 where 'a' like 'pilot\\_%';")).not.toThrow();
    expect(() => check!("select 1;\n  \\! echo probe")).toThrow(META);
  });
});

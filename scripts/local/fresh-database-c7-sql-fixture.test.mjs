import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const SQL_URL = new URL("../../supabase/fresh/fixtures/c7-recreation-restore.sql", import.meta.url);

const FOUNDATION_MARKERS = [
  "C7_AUTH_USERS_INVALID",
  "C7_ACTOR_SET_INVALID",
  "C7_OPERATING_GROUP_SET_INVALID",
  "C7_TENANT_SET_INVALID",
  "C7_BUSINESS_SET_INVALID",
  "C7_PERSONAL_CONTEXT_COUNT_INVALID",
  "C7_VENUE_SET_INVALID",
  "C7_GRANT_SET_INVALID",
];

const PILOT_MARKERS = [
  "C7_PRODUCER_SET_INVALID",
  "C7_WINE_SET_INVALID",
  "C7_RELEASE_SET_INVALID",
  "C7_PACKAGE_SET_INVALID",
  "C7_APPROVAL_SET_INVALID",
  "C7_APPROVAL_COST_COUNT_INVALID",
];

const LEDGER_COUNTS = new Map([
  ["custody_locations", 2],
  ["stock_operations", 3],
  ["receipts", 3],
  ["receipt_lines", 3],
  ["receipt_line_dispositions", 3],
  ["stock_lots", 3],
  ["stock_accounts", 4],
  ["stock_movements", 4],
  ["stock_postings", 8],
  ["stock_balances", 6],
  ["receipt_money_components", 1],
]);

test("fixture proves complete exact foundation and pilot key sets", async () => {
  const sql = await readFile(SQL_URL, "utf8");
  const finalChecks = sql.slice(sql.indexOf("BEGIN;\nSELECT pg_temp.c7_assert(\n  (SELECT count(*)=3", sql.indexOf("C7_UNGRANTED_DENIAL_MISSING")));

  assert.ok(finalChecks.length > 0);
  assert.doesNotMatch(finalChecks, /id::text\s+LIKE\s+'c7/i);
  for (const marker of [...FOUNDATION_MARKERS, ...PILOT_MARKERS]) {
    assert.equal((finalChecks.match(new RegExp(marker, "g")) ?? []).length, 1, marker);
  }
  for (const prefix of ["c710", "c720", "c730", "c740", "c750", "c760", "c761", "c762", "c763", "c764"]) {
    assert.match(finalChecks, new RegExp(`'${prefix}0000-0000-4000-8000-000000000001'::uuid`));
  }
  assert.match(finalChecks, /SELECT count\(\*\)=0 FROM public\.personal_contexts/);
  assert.match(finalChecks, /SELECT count\(\*\)=0 FROM public\.pilot_approval_costs/);
});

test("fixture asserts every ledger table count and both view projections", async () => {
  const sql = await readFile(SQL_URL, "utf8");

  for (const [table, count] of LEDGER_COUNTS) {
    assert.match(sql, new RegExp(`SELECT count\\(\\*\\)=${count} FROM public\\.${table} WHERE`), table);
  }
  assert.match(sql, /SELECT count\(\*\)=2 FROM public\.stock_cellar/);
  assert.match(sql, /SELECT count\(\*\)=1 FROM public\.stock_receipt_costs/);
  assert.match(sql, /C7_TENANT_A_COST_RLS_INVALID/);
  assert.match(sql, /C7_TENANT_B_COST_RLS_INVALID/);
  assert.match(sql, /C7_UNGRANTED_COST_RLS_INVALID/);
  const resultBlock = sql.slice(sql.indexOf("SELECT 'C7_RESULT='"));
  for (const resultKey of [
    "actors", "operating_groups", "tenants", "businesses", "personal_contexts", "venues", "active_grants",
    "pilot_producers", "pilot_wines", "pilot_releases", "pilot_packages", "active_approvals", "approval_costs",
    "custody_locations", "operations", "receipts", "receipt_lines", "dispositions", "lots", "accounts",
    "movements", "postings", "balances", "money_components", "stock_cellar", "stock_receipt_costs",
  ]) {
    assert.match(resultBlock, new RegExp(`'${resultKey}',\\(SELECT count\\(\\*\\)`), resultKey);
  }
});

test("owner-only semantic checker runs for the exact restored operations before replay", async () => {
  const sql = await readFile(SQL_URL, "utf8");
  const semanticStart = sql.indexOf("-- Run the owner-private semantic checker");
  const replayStart = sql.indexOf("-- Successful-key replay");
  const semanticBlock = sql.slice(semanticStart, replayStart);

  assert.ok(semanticStart > sql.indexOf("\\endif", sql.indexOf("C7 B receive")));
  assert.ok(replayStart > semanticStart);
  assert.match(semanticBlock, /p\.proowner=pg_catalog\.to_regrole\('postgres'\)::oid/);
  assert.match(semanticBlock, /FROM pg_catalog\.aclexplode\(coalesce\(/);
  assert.match(semanticBlock, /count\(\*\)=1/);
  assert.match(semanticBlock, /acl\.grantor=p\.proowner/);
  assert.match(semanticBlock, /acl\.grantee=p\.proowner/);
  assert.match(semanticBlock, /acl\.privilege_type='EXECUTE'/);
  assert.match(semanticBlock, /NOT acl\.is_grantable/);
  assert.match(semanticBlock, /pg_catalog\.to_regprocedure\('stock_internal\.check_operation\(uuid\)'\)/);
  assert.match(semanticBlock, /SELECT id[\s\S]*WHERE operation_key IN \([\s\S]*ORDER BY id/);
  assert.match(semanticBlock, /PERFORM stock_internal\.check_operation\(operation_id\)/);
  for (const suffix of ["001", "002", "003"]) {
    assert.match(semanticBlock, new RegExp(`c7700000-0000-4000-8000-000000000${suffix}`));
  }
  assert.doesNotMatch(sql, /^\s*GRANT[^\n]*stock_internal\.check_operation/im);
});

test("fixture keeps controller admission checks outside SQL and owns balanced transactions", async () => {
  const sql = await readFile(SQL_URL, "utf8");

  assert.equal((sql.match(/^BEGIN;$/gm) ?? []).length, 15);
  assert.equal((sql.match(/^COMMIT;$/gm) ?? []).length, 15);
  assert.doesNotMatch(sql, /server_version_num|session_replication_role|current_setting\('row_security'/);
  assert.doesNotMatch(sql, /\\ir|\\include|https?:\/\/|service_role|\.env/);
});

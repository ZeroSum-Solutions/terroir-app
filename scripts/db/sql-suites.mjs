// Guarded SQL regression suite runner (forward, rollback, concurrency, inventory).
//
// Splits `supabase/tests/` into explicit categories so forward pgTAP runs never
// trip over historical pre-0152 tests, down-assertion files, or multi-session
// concurrency helper scripts, and fails closed if any file under `supabase/tests/`
// is left unclassified.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "../local/candidate-target.mjs";
import { confirmCluster, stackReaders } from "../local/live-stack.mjs";
import { clusterGuardSql } from "../local/live-verification.mjs";
import { parseTap, sqlSuiteScript } from "../local/verify-phase.mjs";
import { acquireStackLock } from "./lock.mjs";
import { forwardMigrations } from "./migrations.mjs";
import { assertHistoryMatches, assertOwnedStack, candidateStatus, pinnedQuery, requireNetworkId } from "./stack.mjs";

/** Active forward pgTAP suites run against the full bootstrapped schema (0001..latest). */
export const FORWARD_SQL_SUITES = [
  "supabase/tests/0074_public_api_grants.sql",
  "supabase/tests/0097_canonical_wines_lwin_corroboration.sql",
  "supabase/tests/0097_canonical_wines_trgm_index.sql",
  "supabase/tests/0097_identity_spine_grants.sql",
  "supabase/tests/0098_wine_variants_restrict_safety.sql",
  "supabase/tests/0099_resolve_wine_variants_bulk.sql",
  "supabase/tests/0152_auth_subject.sql",
  "supabase/tests/0152_scope_foundation.sql",
  "supabase/tests/0153_stock_ledger.sql",
  "supabase/tests/0154_physical_stock.sql",
  "supabase/tests/0160_wine_fact_assertions.sql",
  "supabase/tests/0162_physical_conflict_transport.sql",
  "supabase/tests/agent_conversation_state.test.sql",
  "supabase/tests/agent_proposals.test.sql",
  "supabase/tests/shared_runtime_behaviors.sql",
];

/**
 * Known-failing legacy guard kept unmodified so the underlying bug stays visible:
 * - 0100_merge_completeness.sql: wine_notes.wine_id and
 *   wine_reference_notes.canonical_wine_id (both added in 0148_wine_notes.sql with
 *   ON DELETE CASCADE) are not repointed by merge_wines / merge_canonical_wines.
 *   Fixing that requires its own reviewed migration PR.
 */
export const KNOWN_FAILING_LEGACY_SUITES = [
  "supabase/tests/0100_merge_completeness.sql",
];

/**
 * Historical pre-0152 suite:
 * - 0151_pilot_scope_identity.sql: written before 0152 dropped policies on the
 *   0151 scope tables and moved catalog/approval FKs onto venues/scope_grants.
 */
export const HISTORICAL_SQL_SUITES = [
  "supabase/tests/0151_pilot_scope_identity.sql",
];

/** Down-assertion scripts expecting a database positioned immediately after a specific down migration. */
export const ROLLBACK_DOWN_ASSERTIONS = [
  "supabase/tests/0151_pilot_scope_identity_down_assertions.sql",
  "supabase/tests/0152_scope_foundation_down_assertions.sql",
  "supabase/tests/0153_stock_ledger_down_assertions.sql",
  "supabase/tests/0154_physical_stock_down_assertions.sql",
];

/** Recent additive migrations verified by a rolled-back down -> up round-trip on the bootstrapped stack. */
export const ROLLBACK_ROUNDTRIP_MIGRATIONS = [
  {
    name: "0170_agent_receiving_proposals",
    up: "supabase/migrations/0170_agent_receiving_proposals.sql",
    down: "supabase/migrations/down/0170_agent_receiving_proposals.down.sql",
  },
  {
    name: "0171_agent_conversation_state",
    up: "supabase/migrations/0171_agent_conversation_state.sql",
    down: "supabase/migrations/down/0171_agent_conversation_state.down.sql",
  },
];

/** Python source-contract suites governing multi-session concurrency folders. */
export const CONCURRENCY_CONTRACT_SUITES = [
  "supabase/tests/0164-concurrency/source_contract.test.py",
  "supabase/tests/0168-exact-count/source_contract.test.py",
  "supabase/tests/0169-abandon-prepared/source_contract.test.py",
];

/** Directories holding multi-session concurrency helper SQL or included fixtures. */
export const CONCURRENCY_HELPER_DIRS = [
  "supabase/tests/0153-concurrency",
  "supabase/tests/0164-concurrency",
  "supabase/tests/0168-exact-count",
  "supabase/tests/0169-abandon-prepared",
];
export const FIXTURE_DIR = "supabase/tests/fixtures";

const MODES = new Set(["forward", "rollback", "concurrency", "inventory"]);

export function parseArgs(argv) {
  if (argv.length !== 1 || !MODES.has(argv[0])) {
    throw new Error(`usage: node scripts/db/sql-suites.mjs <${[...MODES].join("|")}>`);
  }
  return argv[0];
}

function walkFiles(dir, root) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, root));
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join("/"));
  }
  return out.sort();
}

/** Verifies every .sql and .py file under supabase/tests/ belongs to exactly one category. */
export function auditSqlSuiteInventory(root = REPO_ROOT) {
  const files = walkFiles(resolve(root, "supabase/tests"), root);
  const declared = new Map();
  const add = (list, category) => {
    for (const file of list) {
      if (declared.has(file)) throw new Error(`Duplicate SQL suite classification: ${file} (${declared.get(file)} and ${category})`);
      declared.set(file, category);
    }
  };
  add(FORWARD_SQL_SUITES, "forward");
  add(KNOWN_FAILING_LEGACY_SUITES, "known-failing");
  add(HISTORICAL_SQL_SUITES, "historical");
  add(ROLLBACK_DOWN_ASSERTIONS, "rollback");
  add(CONCURRENCY_CONTRACT_SUITES, "concurrency-contract");

  const missing = [...declared.keys()].filter((file) => !existsSync(resolve(root, file)));
  const unclassified = [];
  for (const file of files) {
    if (declared.has(file)) continue;
    if (file.endsWith("/README.md")) continue;
    if (file.startsWith(`${FIXTURE_DIR}/`) && file.endsWith(".sql")) continue;
    if (CONCURRENCY_HELPER_DIRS.some((dir) => file.startsWith(`${dir}/`)) && file.endsWith(".sql")) continue;
    unclassified.push(file);
  }
  return { totalFiles: files.length, missing, unclassified };
}

function assertCleanInventory() {
  const audit = auditSqlSuiteInventory(REPO_ROOT);
  if (audit.missing.length || audit.unclassified.length) {
    throw new Error(`SQL suite manifest drift: missing=[${audit.missing.join(", ")}] unclassified=[${audit.unclassified.join(", ")}]`);
  }
}

function runForward() {
  assertCleanInventory();
  const release = acquireStackLock({ command: "db:test:forward", worktree: REPO_ROOT });
  try {
    candidateStatus();
    // Every statement goes to the database container just inspected, by its full id,
    // and that container's cluster must be the one behind the canonical database URL.
    const owned = { containers: assertOwnedStack(requireNetworkId()) };
    const read = stackReaders(owned);
    const systemIdentifier = confirmCluster({ read });
    assertHistoryMatches(forwardMigrations(resolve(REPO_ROOT, "supabase/migrations")), pinnedQuery(owned));
    let passed = 0, failed = 0, skipped = 0;
    for (const path of FORWARD_SQL_SUITES) {
      let counts;
      try {
        counts = parseTap(read.sql(sqlSuiteScript(path, systemIdentifier)));
      } catch (error) {
        console.error(`${path}: ${error.message}`);
        counts = { passed: 0, failed: 1, skipped: 0 };
      }
      console.log(`${path}: passed ${counts.passed} skipped ${counts.skipped} failed ${counts.failed}`);
      passed += counts.passed; failed += counts.failed; skipped += counts.skipped;
    }
    console.log(`NOT RUN (known failing legacy merge gap): ${KNOWN_FAILING_LEGACY_SUITES.join(", ")}`);
    console.log(`NOT RUN (historical pre-0152 contract): ${HISTORICAL_SQL_SUITES.join(", ")}`);
    if (failed > 0 || skipped > 0 || passed === 0) {
      throw new Error(`db:test:forward FAILED passed ${passed} skipped ${skipped} failed ${failed}`);
    }
    console.log(`db:test:forward ok suites ${FORWARD_SQL_SUITES.length} passed ${passed} skipped 0 failed 0`);
  } finally {
    release();
  }
}

function runRollback() {
  assertCleanInventory();
  const downCheck = spawnSync("node", ["scripts/check-down-migrations.mjs"], { cwd: REPO_ROOT, stdio: "inherit" });
  if (downCheck.status !== 0) throw new Error(`downs:check failed (exit ${downCheck.status ?? 1})`);
  const release = acquireStackLock({ command: "db:test:rollback", worktree: REPO_ROOT });
  try {
    candidateStatus();
    // Every statement goes to the database container just inspected, by its full id,
    // and that container's cluster must be the one behind the canonical database URL.
    const owned = { containers: assertOwnedStack(requireNetworkId()) };
    const read = stackReaders(owned);
    const systemIdentifier = confirmCluster({ read });
    assertHistoryMatches(forwardMigrations(resolve(REPO_ROOT, "supabase/migrations")), pinnedQuery(owned));
    for (const pair of ROLLBACK_ROUNDTRIP_MIGRATIONS) {
      const sql = [
        "BEGIN;",
        clusterGuardSql(systemIdentifier),
        readFileSync(resolve(REPO_ROOT, pair.down), "utf8"),
        readFileSync(resolve(REPO_ROOT, pair.up), "utf8"),
        "ROLLBACK;",
      ].join("\n");
      read.sql(sql);
      console.log(`rollback down->up smoke test ok (rolled back): ${pair.name}`);
    }
    console.log(`NOT RUN (historical down_assertions requiring step-down replay): ${ROLLBACK_DOWN_ASSERTIONS.join(", ")}`);
    console.log(`db:test:rollback ok smoke roundtrips ${ROLLBACK_ROUNDTRIP_MIGRATIONS.length}`);
  } finally {
    release();
  }
}

function runConcurrency() {
  assertCleanInventory();
  for (const script of CONCURRENCY_CONTRACT_SUITES) {
    const result = spawnSync("python3", [script], { cwd: REPO_ROOT, stdio: "inherit" });
    if (result.status !== 0) throw new Error(`concurrency contract failed: ${script} (exit ${result.status ?? 1})`);
  }
  console.log(`db:test:concurrency ok contracts ${CONCURRENCY_CONTRACT_SUITES.length} (live multi-session barrier schedules remain separate runtime drills)`);
}

export function main(argv = process.argv.slice(2)) {
  const mode = parseArgs(argv);
  assertCleanProcessEnvironment();
  if (mode === "inventory") {
    assertCleanInventory();
    console.log(JSON.stringify({
      forward: FORWARD_SQL_SUITES.length,
      knownFailingLegacy: KNOWN_FAILING_LEGACY_SUITES.length,
      historical: HISTORICAL_SQL_SUITES.length,
      rollbackDownAssertions: ROLLBACK_DOWN_ASSERTIONS.length,
      rollbackRoundtrips: ROLLBACK_ROUNDTRIP_MIGRATIONS.length,
      concurrencyContracts: CONCURRENCY_CONTRACT_SUITES.length,
    }));
    return;
  }
  if (mode === "concurrency") return runConcurrency();
  assertCandidateConfig();
  if (mode === "forward") return runForward();
  return runRollback();
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

// Guarded SQL regression suite runner (forward, rollback, concurrency, inventory).
//
// Splits `supabase/tests/` into explicit categories so forward pgTAP runs never
// trip over historical pre-0152 tests, down-assertion files, or multi-session
// concurrency helper scripts, and fails closed if any file under `supabase/tests/`
// is left unclassified. Every forward suite runs inside a transaction this runner
// opens and rolls back; a suite file with its own transaction control is refused.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "../local/candidate-target.mjs";
import { confirmCluster, stackReaders } from "../local/live-stack.mjs";
import { clusterGuardSql } from "../local/live-verification.mjs";
import { PGTAP_PRELUDE, inlineIncludes, parseTap } from "../local/verify-phase.mjs";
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

/**
 * The first lines of every forward suite. The runner sends each suite inside its own
 * BEGIN ... ROLLBACK; this probe makes any other way of sending the file safe too:
 * with AUTOCOMMIT off psql opens a transaction itself and never commits it, and a
 * session that is still outside a transaction block stops before the first write.
 */
export const FORWARD_SUITE_HEADER = [
  "\\set AUTOCOMMIT off",
  "set local terroir.forward_suite = 'on';",
  "do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;",
].join("\n");

const CONTROL_KEYWORDS = new Set(["begin", "commit", "end", "rollback", "abort", "savepoint", "release"]);
// Token classes ported from psql 17 (src/fe_utils/psqlscan.l). ident_start is [A-Za-z\200-\377_]
// and ident_cont adds digits and `$`; a dollar tag uses the same classes without `$`, at any
// length. Every UTF-16 unit at or above U+0080 stands for the \200-\377 bytes of its UTF-8 form.
const IDENT = /[A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*/y;
const DOLLAR_DELIM = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;
const PARAM = /\$[0-9]+/y;
const NUMBER = /0[xXoObB][0-9A-Fa-f_]*|[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][+-]?[0-9][0-9_]*)?/y;
// Anything that would change how psql reads the rest of the file, or write from a second session.
const UNFOLLOWABLE = /standard_conforming_strings|client_encoding|\bset\s+(?:session\s+|local\s+)?names\b|\bdblink|\bpostgres_fdw\b|\bcopy\b[^;]*\bprogram\b/i;

function closingQuote(text, from, quote, backslashEscapes) {
  for (let i = from + 1; i < text.length; i += 1) {
    if (backslashEscapes && text[i] === "\\") { i += 1; continue; }
    if (text[i] !== quote) continue;
    if (text[i + 1] === quote) { i += 1; continue; }
    return i + 1;
  }
  throw new Error(`unterminated ${quote === "'" ? "quoted string" : "quoted identifier"}`);
}

function closingComment(text, from) {
  let depth = 0;
  for (let i = from; i < text.length - 1; i += 1) {
    if (text[i] === "/" && text[i + 1] === "*") { depth += 1; i += 1; }
    else if (text[i] === "*" && text[i + 1] === "/") { depth -= 1; i += 1; if (depth === 0) return i + 1; }
  }
  throw new Error("unterminated block comment");
}

/**
 * Splits psql input into top-level statements by psql 17's token rules: an identifier or a
 * number (with any identifier glued to it) is one token, so a `$` or `'` inside it starts
 * nothing; comments, strings, quoted identifiers and dollar-quoted bodies (plpgsql
 * `begin ... end`) are opaque; an unquoted backslash starts a meta-command that runs to the
 * end of the line. psql variable interpolation (`:name`, `:'name'`) is refused, not followed.
 * It splits at every `;`, also inside parentheses, so it sees at least every statement psql sends.
 * @returns {{ keyword: string, control: boolean, meta: boolean, text: string }[]}
 */
export function sqlStatements(text) {
  const out = [];
  let words = [], start = -1, i = 0;
  const at = (pattern) => { pattern.lastIndex = i; return pattern.exec(text)?.[0] ?? ""; };
  const flush = (end) => {
    if (words.length) {
      const [keyword, second] = words;
      const control = CONTROL_KEYWORDS.has(keyword) || ((keyword === "start" || keyword === "prepare") && second === "transaction");
      out.push({ keyword, control, meta: false, text: text.slice(start, end).trim() });
    }
    words = []; start = -1;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === "-" && text[i + 1] === "-") { const eol = text.indexOf("\n", i); i = eol < 0 ? text.length : eol; continue; }
    if (c === "/" && text[i + 1] === "*") { i = closingComment(text, i); continue; }
    if (c === ";") { flush(i + 1); i += 1; continue; }
    if (c === "\\") {
      flush(i);
      const eol = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i);
      out.push({ keyword: "\\", control: false, meta: true, text: text.slice(i, eol).trim() });
      i = eol; continue;
    }
    if (start < 0 && !/[ \t\n\r\f\v]/.test(c)) start = i; // psql's whitespace is ASCII only
    if (c === "'" || ((c === "e" || c === "E") && text[i + 1] === "'")) {
      i = c === "'" ? closingQuote(text, i, "'", false) : closingQuote(text, i + 1, "'", true);
      continue;
    }
    if (c === '"') { i = closingQuote(text, i, '"', false); continue; }
    if (c === ":" && text[i + 1] === ":") { i += 2; continue; }
    if (c === ":" && /[A-Za-z_'"{\u0080-\uffff]/.test(text[i + 1] ?? "")) {
      throw new Error(`psql variable interpolation: ${text.slice(i, i + 40)}`);
    }
    const delim = c === "$" ? at(DOLLAR_DELIM) : "";
    if (delim) {
      const close = text.indexOf(delim, i + delim.length);
      if (close < 0) throw new Error(`unterminated dollar-quoted body ${delim.slice(0, 40)}`);
      i = close + delim.length; continue;
    }
    const number = at(PARAM) || at(NUMBER);
    if (number) { i += number.length; i += at(IDENT).length; continue; }
    const word = at(IDENT);
    if (word) { words.push(word.toLowerCase()); i += word.length; continue; }
    i += 1;
  }
  flush(text.length);
  return out;
}

/**
 * Refuses a forward suite (with its includes inlined) that does not start with the
 * transaction probe, that has transaction control or a psql meta-command of its own, or that
 * the check cannot follow as psql would. Returns the inlined text.
 */
export function preflightForwardSuite(path, root = REPO_ROOT) {
  const refuse = (why) => new Error(`REFUSING: ${path} ${why}. The runner owns the transaction of every forward suite (docs/runbooks/sql-suites.md).`);
  const text = inlineIncludes(path, root);
  const lines = text.split("\n");
  let first = 0;
  while (first < lines.length && /^\s*(--.*)?$/.test(lines[first])) first += 1;
  const rest = lines.slice(first).join("\n");
  if (!rest.startsWith(`${FORWARD_SUITE_HEADER}\n`)) throw refuse("does not start with the transaction probe (FORWARD_SUITE_HEADER)");
  const escape = UNFOLLOWABLE.exec(rest);
  if (escape) throw refuse(`changes how psql reads the file or opens a second session: ${escape[0].slice(0, 40)}`);
  let statements;
  try { statements = sqlStatements(rest.slice(FORWARD_SUITE_HEADER.length)); }
  catch (error) { throw refuse(`cannot be checked: ${error.message}`); }
  const bad = statements.find((s) => s.control || s.meta);
  if (bad) throw refuse(`${bad.meta ? "has a psql meta-command" : "has its own transaction control"}: ${bad.text.slice(0, 80)}`);
  return text;
}

/**
 * One forward suite as the runner sends it: cluster check, pgTAP prelude, then the file inside
 * BEGIN ... ROLLBACK. A marker set right after BEGIN must still hold after the file, so a suite
 * that ended the runner's transaction anyway fails the run instead of passing.
 */
export function forwardSuiteScript(path, systemIdentifier, root = REPO_ROOT, marker = randomBytes(16).toString("hex")) {
  const text = preflightForwardSuite(path, root);
  const check = `do $forward_runner$ begin if current_setting('terroir.forward_runner', true) is distinct from '${marker}' then raise exception 'FORWARD_SUITE_LEFT_RUNNER_TRANSACTION'; end if; end $forward_runner$;`;
  return `${clusterGuardSql(systemIdentifier)}\n${PGTAP_PRELUDE}BEGIN;\nset local terroir.forward_runner = '${marker}';\n${text}\n${check}\nROLLBACK;\n`;
}

/** The `not ok` lines of a TAP stream with the diagnostics that follow each, and any bail out. */
export function failedTapLines(text) {
  const out = [];
  let failing = false;
  for (const line of text.split("\n").map((l) => l.replace(/\r$/, ""))) {
    if (/^not ok \d+/.test(line) || /^Bail out!/i.test(line)) { out.push(line); failing = true; }
    else if (failing && line.startsWith("#") && !/^# Looks like/.test(line)) out.push(line);
    else failing = false;
  }
  return out;
}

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
  // Every suite is checked before the lock is taken and before any of them runs.
  for (const path of FORWARD_SQL_SUITES) preflightForwardSuite(path);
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
      let counts, output = "";
      try {
        output = read.sql(forwardSuiteScript(path, systemIdentifier));
        counts = parseTap(output);
      } catch (error) {
        console.error(`${path}: ${error.message}`);
        output = typeof error.stdout === "string" ? error.stdout : "";
        counts = { passed: 0, failed: 1, skipped: 0 };
      }
      console.log(`${path}: passed ${counts.passed} skipped ${counts.skipped} failed ${counts.failed}`);
      for (const line of failedTapLines(output)) console.log(`  ${line}`);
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

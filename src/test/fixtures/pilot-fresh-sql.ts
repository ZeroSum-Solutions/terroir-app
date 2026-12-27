// Owner-role SQL execution and statement building for the fresh-profile
// pilot fixture. See ./pilot-fresh.ts for the full module header
// (provisioning authority, required-env documentation) — this file holds
// only the SQL-shaped pieces split out to keep files under the repo's
// file-size budget. No behavior differs from the pre-split module.

import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clusterGuardSql } from "../../../scripts/local/live-verification.mjs";

import {
  freshId, provisioningIds, type Actor, type OwnerTarget, type PilotFreshActorName, type ProvisioningIds,
} from "./pilot-fresh-env";

export type { OwnerTarget, ProvisioningIds };

export const sqlLiteral = (value: string): string => `'${value.replace(/'/g, "''")}'`;

const MAX_ERROR_DETAIL_LENGTH = 500;

/** Strips the connection string and its password from diagnostic text. */
function redactDbUrl(text: string, dbUrl: string): string {
  let redacted = text.split(dbUrl).join("***REDACTED_DB_URL***");
  const passwordMatch = dbUrl.match(/:\/\/[^:@/\s]+:([^@/\s]*)@/);
  if (passwordMatch?.[1]) {
    redacted = redacted.split(passwordMatch[1]).join("***");
  }
  return redacted;
}

function commandErrorDetail(error: unknown, dbUrl: string): string {
  const stderr =
    error && typeof error === "object" && "stderr" in error
      ? String((error as { stderr?: Buffer | string }).stderr ?? "")
      : "";
  const message = error instanceof Error ? error.message : String(error);
  const combined = [stderr.trim(), message.trim()].filter(Boolean).join(" | ");
  return redactDbUrl(combined, dbUrl).slice(0, MAX_ERROR_DETAIL_LENGTH) || "no diagnostic output";
}

/**
 * Builds a minimal libpq PG* environment from `dbUrl` so credentials never
 * appear in argv and ambient PG* variables cannot override the candidate target.
 */
export function psqlConnectionEnv(dbUrl: string): NodeJS.ProcessEnv {
  const url = new URL(dbUrl);
  // Each variable by name: live-suite admission accepts only named environment reads.
  const inherited = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG };
  const env: Record<string, string | undefined> = Object.fromEntries(Object.entries(inherited).filter(([, value]) => value !== undefined));
  if (url.hostname) env.PGHOST = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (url.port) env.PGPORT = url.port;
  const dbName = url.pathname.replace(/^\//, "");
  if (dbName) env.PGDATABASE = decodeURIComponent(dbName);
  if (url.username) env.PGUSER = decodeURIComponent(url.username);
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  const sslMode = url.searchParams.get("sslmode");
  if (sslMode) env.PGSSLMODE = sslMode;
  return env as NodeJS.ProcessEnv;
}

/**
 * The script for one owner statement batch: a single transaction that first
 * refuses another cluster (clusterGuardSql, compared with the id the runner
 * verified) and another role, and only then runs the caller's SQL:
 *
 *   \set ON_ERROR_STOP on
 *   BEGIN;                      (BEGIN READ ONLY; for a query)
 *   DO $cluster_guard$ ... $cluster_guard$;
 *   DO $owner_guard$ ... $owner_guard$;
 *   <body>
 *   COMMIT;
 *
 * ON_ERROR_STOP plus the one transaction roll everything back on any error. The
 * expected values are embedded as SQL literals, not psql variables, whose
 * interpolation inside a dollar-quoted DO body is easy to get wrong. The bodies
 * this fixture builds contain no BEGIN/COMMIT of their own.
 */
export function ownerScript(target: OwnerTarget, body: string, mode: "write" | "read" = "write"): string {
  return `
\\set ON_ERROR_STOP on
${mode === "read" ? "BEGIN READ ONLY;" : "BEGIN;"}

${clusterGuardSql(target.systemIdentifier)}

DO $owner_guard$
BEGIN
  IF current_user <> ${sqlLiteral(target.ownerRole)} THEN
    RAISE EXCEPTION 'OWNER_ROLE_MISMATCH: %', current_user;
  END IF;
END
$owner_guard$;

${body}

COMMIT;
`.trim();
}

/** Runs psql on one script file with the connection in PG* variables, never argv. */
function runScript(target: OwnerTarget, script: string, what: string, readOutput: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "pilot-fresh-"));
  const file = join(dir, "owner.sql");
  try {
    writeFileSync(file, script, "utf8");
    return execFileSync("psql", ["-X", "-q", ...(readOutput ? ["-At"] : []), "-f", file], {
      env: psqlConnectionEnv(target.dbUrl),
      encoding: "utf8",
      stdio: ["ignore", readOutput ? "pipe" : "ignore", "pipe"],
      timeout: 600_000,
      killSignal: "SIGKILL",
    }) ?? "";
  } catch (error) {
    throw new Error(`Fresh pilot fixture owner-role ${what} failed: ${commandErrorDetail(error, target.dbUrl)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runs `sqlBody` as the owner role like runOwnerSql, but without waiting: the one transaction (behind the same guards) is
 * open while the returned promise is pending, so a test can hold a row lock for as long as the body sleeps and send other
 * commands meanwhile. The promise settles when the transaction has ended.
 */
export function startOwnerHold(target: OwnerTarget, sqlBody: string): Promise<void> {
  assertNoMetaCommandLine(sqlBody);
  const dir = mkdtempSync(join(tmpdir(), "pilot-fresh-"));
  const file = join(dir, "owner.sql");
  writeFileSync(file, ownerScript(target, sqlBody), "utf8");
  return new Promise<void>((resolve, reject) => {
    execFile("psql", ["-X", "-q", "-f", file], { env: psqlConnectionEnv(target.dbUrl), encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" }, (error, _out, stderr) => {
      rmSync(dir, { recursive: true, force: true });
      if (error) reject(new Error(`Fresh pilot fixture owner-role hold failed: ${commandErrorDetail({ stderr, message: error.message }, target.dbUrl)}`));
      else resolve();
    });
  });
}

/** A line whose first non-space character is a backslash: psql reads it as a meta-command. */
const META_COMMAND_LINE = /^[^\S\n]*\\/m;

/**
 * Refuses an owner body with a line that starts with a backslash (`\!`, `\i`, `\set`):
 * psql would run it as a meta-command, not send it to the server. Checked before the
 * script file is written. A backslash later in a line (`like 'pilot\_%'`) is left to
 * the body; see "Limits of admission" in docs/runbooks/local-stack.md.
 */
export function assertNoMetaCommandLine(body: string): void {
  if (META_COMMAND_LINE.test(body.replace(/\r/g, "\n"))) {
    throw new Error("REFUSING: an owner SQL body has a line that starts with a backslash (a psql meta-command); nothing was run.");
  }
}

/**
 * Runs `sqlBody` as the owner role on the verified cluster, in one transaction
 * behind the cluster and role guards (ownerScript). This is the ONLY authorized
 * write path for the canonical scope/catalog tables — see the module header.
 * Never pass service-role or anon credentials here. A failure carries psql's
 * stderr, best-effort redacted of the connection string and password and
 * truncated, as a diagnostic aid rather than a guarantee.
 */
export function runOwnerSql(target: OwnerTarget, sqlBody: string): void {
  assertNoMetaCommandLine(sqlBody);
  runScript(target, ownerScript(target, sqlBody), "provisioning", false);
}

/** Runs one read-only query as the owner role on the verified cluster. */
export function runOwnerQuery(target: OwnerTarget, sqlQuery: string): string[] {
  assertNoMetaCommandLine(sqlQuery);
  const output = runScript(target, ownerScript(target, `${sqlQuery.trim().replace(/;$/, "")};`, "read"), "query", true);
  return output.split("\n").filter(Boolean);
}

/**
 * Runs a whole transaction script the caller built (the live journal's replay,
 * scripts/local/live-journal.mjs undoTransaction) as the owner role and returns its
 * output. Refused unless the script is exactly one transaction whose first statement
 * after BEGIN is the cluster guard for the verified cluster; the owner-role guard is
 * added right after it, and ON_ERROR_STOP rolls everything back on any error.
 */
export function runOwnerTransaction(target: OwnerTarget, script: string): string {
  return runScript(target, ownerTransactionScript(target, script), "journal replay", true);
}

/** A statement that ends or starts a transaction (not a PL/pgSQL block's BEGIN). */
const TRANSACTION_CONTROL = /^\s*(?:BEGIN|COMMIT|ROLLBACK|END|ABORT|START\s+TRANSACTION)(?:\s+(?:WORK|TRANSACTION|READ\s+\w+))*\s*;/im;

/** The script runOwnerTransaction sends: the caller's statements inside ownerScript. */
export function ownerTransactionScript(target: OwnerTarget, script: string): string {
  assertNoMetaCommandLine(script);
  const head = `BEGIN;\n${clusterGuardSql(target.systemIdentifier)}\n`;
  const body = script.trim();
  const inner = body.startsWith(head) && body.endsWith("\nCOMMIT;") ? body.slice(head.length, -"COMMIT;".length).trim() : null;
  if (inner === null || TRANSACTION_CONTROL.test(inner)) {
    throw new Error("REFUSING: an owner transaction must be one BEGIN ... COMMIT that starts with the verified cluster's guard.");
  }
  return ownerScript(target, inner);
}

/** `source_system` for every synthetic catalog row this fixture writes. */
const SOURCE_SYSTEM = "'pilot_fresh_fixture'";

const values = (rows: string[][]): string =>
  rows.map((row) => `(${row.join(", ")})`).join(",\n  ");

/**
 * Builds the owner-role provisioning SQL (canonical scope rows + synthetic
 * catalog rows for one run) and the ids it inserts. No BEGIN/COMMIT here:
 * runOwnerSql wraps this body in its own single transaction alongside the
 * owner-role guard.
 */
/** The signup restaurant handle_new_user() gave one user, as the owner session captured it. */
export type CapturedSignup = { restaurantId: string; restaurantName: string };

export function buildProvisioningSql(
  runId: string,
  names: PilotFreshActorName[],
  actors: Record<PilotFreshActorName, Actor>,
  agentSignup: CapturedSignup,
): { ids: ProvisioningIds; sql: string } {
  const ids = provisioningIds(runId);
  const { groupId, businesses, venues, actorRowIds, catalog } = ids;
  const grants = {
    a1: freshId(runId, "grant-a1"),
    a1Cost: freshId(runId, "grant-a1cost"),
    a2: freshId(runId, "grant-a2"),
    b1: freshId(runId, "grant-b1"),
    revoked: revokedGrantId(runId),
    agent: freshId(runId, "grant-agent"),
  };
  const actorRow = (name: PilotFreshActorName): string =>
    `(SELECT id FROM public.actors WHERE auth_user_id = ${sqlLiteral(actors[name].id)})`;

  const sql = `
INSERT INTO public.operating_groups (id, name) VALUES
  (${sqlLiteral(groupId)}, ${sqlLiteral(`Q Fresh Group ${runId}`)});

INSERT INTO public.tenants (id, kind, name) VALUES
  ${values([
    [sqlLiteral(businesses.a), "'business'", sqlLiteral(`Q Fresh Business A ${runId}`)],
    [sqlLiteral(businesses.b), "'business'", sqlLiteral(`Q Fresh Business B ${runId}`)],
  ])};

INSERT INTO public.businesses (id, group_id) VALUES
  ${values([
    [sqlLiteral(businesses.a), sqlLiteral(groupId)],
    [sqlLiteral(businesses.b), sqlLiteral(groupId)],
  ])};

INSERT INTO public.venues (id, business_id, name) VALUES
  ${values([
    [sqlLiteral(venues.a1), sqlLiteral(businesses.a), sqlLiteral(`Q Fresh Venue A1 ${runId}`)],
    [sqlLiteral(venues.a2), sqlLiteral(businesses.a), sqlLiteral(`Q Fresh Venue A2 ${runId}`)],
    [sqlLiteral(venues.b1), sqlLiteral(businesses.b), sqlLiteral(`Q Fresh Venue B1 ${runId}`)],
  ])};

INSERT INTO public.actors (id, auth_user_id) VALUES
  ${values(
    names.map((name) => [
      sqlLiteral(actorRowIds[name]),
      sqlLiteral(actors[name].id),
    ]),
  )};

INSERT INTO public.scope_grants (
  id, actor_id, tenant_id, tenant_kind, scope_kind, venue_id, role_label,
  can_view_catalog, view_cost, can_receive, can_correct, enter_cost,
  granted_by_actor_id
) VALUES
  ${values([
    // a1: the receiving operator the E2E signs in as. Catalog + can_receive,
    // no cost of any kind, so the no-cost receive path is exactly what it can do.
    [sqlLiteral(grants.a1), actorRow("a1"), sqlLiteral(businesses.a), "'business'", "'venue'", sqlLiteral(venues.a1), "'staff'", "true", "false", "true", "false", "false", actorRow("a1Cost")],
    // a1Cost: the owner. Everything a1 can do, plus cost entry/visibility
    // (0153:551 requires enter_cost AND view_cost on ONE grant) and can_correct.
    [sqlLiteral(grants.a1Cost), actorRow("a1Cost"), sqlLiteral(businesses.a), "'business'", "'venue'", sqlLiteral(venues.a1), "'owner'", "true", "true", "true", "true", "true", actorRow("a1Cost")],
    // a2 and b1 are the scope-separation actors: catalog only, so a denial
    // here is about scope and capability, never about a missing grant row.
    [sqlLiteral(grants.a2), actorRow("a2"), sqlLiteral(businesses.a), "'business'", "'venue'", sqlLiteral(venues.a2), "'staff'", "true", "false", "false", "false", "false", actorRow("a1Cost")],
    [sqlLiteral(grants.b1), actorRow("b1"), sqlLiteral(businesses.b), "'business'", "'venue'", sqlLiteral(venues.b1), "'owner'", "true", "true", "false", "false", "false", actorRow("b1")],
    // revoked keeps can_receive so that revocation, not a missing capability,
    // is what the revocation case proves.
    [sqlLiteral(grants.revoked), actorRow("revoked"), sqlLiteral(businesses.a), "'business'", "'venue'", sqlLiteral(venues.a1), "'owner'", "true", "true", "true", "false", "true", actorRow("a1Cost")],
    // agent: the read-only agent viewer the CLI and MCP sign in as. A separate
    // actor on A1 with catalog visibility only: no cost and no write capability,
    // so a leaked agent session cannot commit stock through PostgREST either.
    [sqlLiteral(grants.agent), actorRow("agent"), sqlLiteral(businesses.a), "'business'", "'venue'", sqlLiteral(venues.a1), "'staff'", "true", "false", "false", "false", "false", actorRow("a1Cost")],
  ])};

-- One approved product for business A / venue A1: the Foucault Clos Rougeard
-- 2019 750 ml bottle e2e/pilot-receiving.test.ts searches for. Every id is in
-- the f153a000 namespace and every natural key is run-scoped, because
-- canonical_key and (source_system, source_id) are globally unique.
INSERT INTO public.pilot_producers (id, canonical_key, source_system, source_id, name, country_code) VALUES
  (${sqlLiteral(catalog.producerId)}, ${sqlLiteral(`q-fresh-${runId}-producer-foucault`)}, ${SOURCE_SYSTEM}, ${sqlLiteral(`${runId}-producer-foucault`)}, 'Foucault', 'FR');

INSERT INTO public.pilot_wines (id, producer_id, canonical_key, source_system, source_id, name) VALUES
  (${sqlLiteral(catalog.wineId)}, ${sqlLiteral(catalog.producerId)}, ${sqlLiteral(`q-fresh-${runId}-wine-clos-rougeard`)}, ${SOURCE_SYSTEM}, ${sqlLiteral(`${runId}-wine-clos-rougeard`)}, 'Clos Rougeard');

INSERT INTO public.pilot_releases (id, wine_id, canonical_key, source_system, source_id, vintage_kind, vintage_year) VALUES
  (${sqlLiteral(catalog.releaseId)}, ${sqlLiteral(catalog.wineId)}, ${sqlLiteral(`q-fresh-${runId}-release-2019`)}, ${SOURCE_SYSTEM}, ${sqlLiteral(`${runId}-release-2019`)}, 'year', 2019);

INSERT INTO public.pilot_packages (id, release_id, canonical_key, source_system, source_id, package_kind, volume_ml) VALUES
  (${sqlLiteral(catalog.packageId)}, ${sqlLiteral(catalog.releaseId)}, ${sqlLiteral(`q-fresh-${runId}-package-750`)}, ${SOURCE_SYSTEM}, ${sqlLiteral(`${runId}-package-750`)}, 'bottle', 750);

-- approved_by/withdrawn_by reference auth.users(id), not public.actors(id).
INSERT INTO public.pilot_catalog_approvals (id, package_id, business_id, venue_id, source_system, source_ref, approved_by) VALUES
  (${sqlLiteral(catalog.approvalId)}, ${sqlLiteral(catalog.packageId)}, ${sqlLiteral(businesses.a)}, ${sqlLiteral(venues.a1)}, ${SOURCE_SYSTEM}, ${sqlLiteral(`Q Fresh approval ${runId}`)}, ${sqlLiteral(actors.a1Cost.id)});

-- Readable only through a grant carrying view_cost, i.e. a1Cost and not a1.
INSERT INTO public.pilot_approval_costs (approval_id, cost_minor, currency, recorded_by) VALUES
  (${sqlLiteral(catalog.approvalId)}, 4250, 'EUR', ${sqlLiteral(actors.a1Cost.id)});

-- Strip the legacy restaurant and owner membership handle_new_user() created on the
-- agent's signup, so the synthetic agent viewer holds zero legacy authority. Only the
-- captured signup restaurant (its id AND its name) is removed, and only while the
-- agent is its one member and that is the agent's one membership; anything else is
-- refused and the whole provisioning transaction rolls back.
DO $agent_strip$
DECLARE
  removed bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM public.memberships WHERE user_id = ${sqlLiteral(actors.agent.id)}::uuid AND restaurant_id <> ${sqlLiteral(agentSignup.restaurantId)}::uuid) THEN
    RAISE EXCEPTION 'AGENT_UNEXPECTED_MEMBERSHIP: the agent signup belongs to a restaurant other than its captured signup restaurant';
  END IF;
  IF EXISTS (SELECT 1 FROM public.memberships WHERE restaurant_id = ${sqlLiteral(agentSignup.restaurantId)}::uuid AND user_id <> ${sqlLiteral(actors.agent.id)}::uuid) THEN
    RAISE EXCEPTION 'AGENT_SIGNUP_SHARED: the captured signup restaurant has another member';
  END IF;
  DELETE FROM public.restaurants WHERE id = ${sqlLiteral(agentSignup.restaurantId)}::uuid AND name = ${sqlLiteral(agentSignup.restaurantName)};
  GET DIAGNOSTICS removed = ROW_COUNT;
  IF removed <> 1 THEN
    RAISE EXCEPTION 'AGENT_SIGNUP_MISSING: the captured signup restaurant is not in the verified database with its name';
  END IF;
END
$agent_strip$;

DO $agent_no_legacy$
DECLARE
  legacy_count bigint;
BEGIN
  SELECT count(*) INTO legacy_count FROM public.memberships WHERE user_id = ${sqlLiteral(actors.agent.id)};
  IF legacy_count <> 0 THEN
    RAISE EXCEPTION 'AGENT_LEGACY_MEMBERSHIP_REMAINS: % row(s)', legacy_count;
  END IF;
END
$agent_no_legacy$;
`.trim();

  return { ids, sql };
}

/** The one venue grant the fixture gives the "revoked" actor (see buildProvisioningSql). */
export function revokedGrantId(runId: string): string {
  return freshId(runId, "grant-revoked");
}

/** The owner session's read of whether that grant is still active: "t" while it is. */
export function grantActiveSql(grantId: string, actorRowId: string): string {
  return `SELECT revoked_at IS NULL FROM public.scope_grants
    WHERE id = ${sqlLiteral(grantId)}::uuid AND actor_id = ${sqlLiteral(actorRowId)}::uuid`;
}

/**
 * Revokes exactly one active grant of the actor, by the actor, at the time the undo
 * journal recorded (a grant_revoked entry), and raises unless exactly one row changed.
 */
export function buildRevokeSql(grantId: string, actorRowId: string, at: string): string {
  return `DO $pilot_fresh_revoke$
DECLARE
  touched bigint;
BEGIN
  UPDATE public.scope_grants
     SET revoked_at = ${sqlLiteral(at)}::timestamptz, revoked_by_actor_id = ${sqlLiteral(actorRowId)}::uuid
   WHERE id = ${sqlLiteral(grantId)}::uuid AND actor_id = ${sqlLiteral(actorRowId)}::uuid AND revoked_at IS NULL;
  GET DIAGNOSTICS touched = ROW_COUNT;
  IF touched <> 1 THEN
    RAISE EXCEPTION 'PILOT_FRESH_REVOKE: % grant(s) revoked, expected exactly 1', touched;
  END IF;
END
$pilot_fresh_revoke$;`;
}

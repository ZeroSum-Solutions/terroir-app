// Owner-role SQL execution and statement building for the fresh-profile
// pilot fixture. See ./pilot-fresh.ts for the full module header
// (provisioning authority, required-env documentation) — this file holds
// only the SQL-shaped pieces split out to keep files under the repo's
// file-size budget. No behavior differs from the pre-split module.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { freshId, type Actor, type PilotFreshActorName } from "./pilot-fresh-env";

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
  const env: Record<string, string | undefined> = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG"] as const) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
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
 * Runs `sqlBody` as the owner role behind FRESH_CANDIDATE_DB_URL, inside the
 * SAME psql session/transaction as an owner-role assertion — not a separate
 * invocation that could authenticate as a different session than the one
 * that performs the writes. The generated script is:
 *
 *   \set ON_ERROR_STOP on
 *   BEGIN;
 *   DO $owner_guard$ ... RAISE EXCEPTION ... END $owner_guard$;
 *   <sqlBody>
 *   COMMIT;
 *
 * so if `current_user` doesn't match `ownerRole` the DO block raises before
 * any caller-supplied statement runs, and the whole thing rolls back
 * together on any later error (ON_ERROR_STOP + one transaction). The
 * expected owner role is embedded as a JS-escaped SQL string literal
 * (sqlLiteral) rather than via psql `-v`/`:'var'` substitution, whose
 * interpolation inside a dollar-quoted DO body is easy to get subtly wrong;
 * `ownerRole` only ever originates from the already-validated
 * FRESH_CANDIDATE_DB_OWNER_ROLE env var, never from row data.
 *
 * This is the ONLY authorized write path for the canonical scope/catalog
 * tables — see the module header. Never pass service-role or anon
 * credentials here. On any psql failure, the thrown error carries psql's
 * stderr (best-effort redacted of the connection string/password —
 * substring matching, not a general secret scanner, so treat it as a
 * diagnostic aid, not a guarantee — and truncated to a safe length) instead
 * of a generic message.
 */
export function runOwnerSql(dbUrl: string, ownerRole: string, sqlBody: string): void {
  const script = `
\\set ON_ERROR_STOP on
BEGIN;

DO $owner_guard$
BEGIN
  IF current_user <> ${sqlLiteral(ownerRole)} THEN
    RAISE EXCEPTION 'OWNER_ROLE_MISMATCH: %', current_user;
  END IF;
END
$owner_guard$;

${sqlBody}

COMMIT;
`.trim();

  const dir = mkdtempSync(join(tmpdir(), "pilot-fresh-"));
  const file = join(dir, "provision.sql");
  try {
    writeFileSync(file, script, "utf8");
    execFileSync("psql", ["-X", "-q", "-f", file], {
      env: psqlConnectionEnv(dbUrl),
      stdio: ["ignore", "ignore", "pipe"],
    });
  } catch (error) {
    throw new Error(
      `Fresh pilot fixture owner-role provisioning failed: ${commandErrorDetail(error, dbUrl)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runs a single read-only SQL query as the verified owner role, keeping
 * connection credentials out of argv and redacting any diagnostic output.
 */
export function runOwnerQuery(dbUrl: string, ownerRole: string, sqlQuery: string): string[] {
  const script = `
\\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $owner_guard$
BEGIN
  IF current_user <> ${sqlLiteral(ownerRole)} THEN
    RAISE EXCEPTION 'OWNER_ROLE_MISMATCH: %', current_user;
  END IF;
END
$owner_guard$;
${sqlQuery.trim().replace(/;$/, "")};
COMMIT;
`.trim();

  const dir = mkdtempSync(join(tmpdir(), "pilot-fresh-q-"));
  const file = join(dir, "query.sql");
  try {
    writeFileSync(file, script, "utf8");
    const output = execFileSync("psql", ["-X", "-q", "-At", "-f", file], {
      env: psqlConnectionEnv(dbUrl),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return output.split("\n").filter(Boolean);
  } catch (error) {
    throw new Error(
      `Fresh pilot fixture owner-role query failed: ${commandErrorDetail(error, dbUrl)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `source_system` for every synthetic catalog row this fixture writes. */
const SOURCE_SYSTEM = "'pilot_fresh_fixture'";

const values = (rows: string[][]): string =>
  rows.map((row) => `(${row.join(", ")})`).join(",\n  ");

export type ProvisioningIds = {
  groupId: string;
  businesses: { a: string; b: string };
  venues: { a1: string; a2: string; b1: string };
  actorRowIds: Record<PilotFreshActorName, string>;
  /** The one approved product this run publishes into business A / venue A1. */
  catalog: {
    producerId: string;
    wineId: string;
    releaseId: string;
    packageId: string;
    approvalId: string;
  };
};

/**
 * Builds the owner-role provisioning SQL (canonical scope rows + synthetic
 * catalog rows for one run) and the ids it inserts. No BEGIN/COMMIT here:
 * runOwnerSql wraps this body in its own single transaction alongside the
 * owner-role guard.
 */
export function buildProvisioningSql(
  runId: string,
  names: PilotFreshActorName[],
  actors: Record<PilotFreshActorName, Actor>,
): { ids: ProvisioningIds; sql: string } {
  const groupId = freshId(runId, "group");
  const businesses = {
    a: freshId(runId, "business-a"),
    b: freshId(runId, "business-b"),
  };
  const venues = {
    a1: freshId(runId, "venue-a1"),
    a2: freshId(runId, "venue-a2"),
    b1: freshId(runId, "venue-b1"),
  };
  const grants = {
    a1: freshId(runId, "grant-a1"),
    a1Cost: freshId(runId, "grant-a1cost"),
    a2: freshId(runId, "grant-a2"),
    b1: freshId(runId, "grant-b1"),
    revoked: freshId(runId, "grant-revoked"),
    agent: freshId(runId, "grant-agent"),
  };
  const actorRowIds = Object.fromEntries(
    names.map((name) => [name, freshId(runId, `actor-${name}`)]),
  ) as Record<PilotFreshActorName, string>;
  const catalog = {
    producerId: freshId(runId, "producer-foucault"),
    wineId: freshId(runId, "wine-clos-rougeard"),
    releaseId: freshId(runId, "release-clos-rougeard-2019"),
    packageId: freshId(runId, "package-clos-rougeard-2019-750"),
    approvalId: freshId(runId, "approval-clos-rougeard-2019-750"),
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

-- Strip the legacy restaurant and owner membership handle_new_user() creates on
-- Auth signup so the synthetic agent viewer holds zero legacy authority and
-- leaves no orphan legacy restaurant behind.
DELETE FROM public.restaurants
WHERE id IN (
  SELECT restaurant_id FROM public.memberships WHERE user_id = ${sqlLiteral(actors.agent.id)}
);
DELETE FROM public.memberships WHERE user_id = ${sqlLiteral(actors.agent.id)};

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

  return { ids: { groupId, businesses, venues, actorRowIds, catalog }, sql };
}

/**
 * Builds the owner-role revoke SQL for a single actor's active scope grant.
 */
export function buildRevokeSql(actorAuthUserId: string): string {
  return `UPDATE public.scope_grants
         SET revoked_at = now(), revoked_by_actor_id = (
           SELECT id FROM public.actors WHERE auth_user_id = ${sqlLiteral(actorAuthUserId)}
         )
         WHERE actor_id = (SELECT id FROM public.actors WHERE auth_user_id = ${sqlLiteral(actorAuthUserId)})
           AND revoked_at IS NULL;`;
}

// Environment parsing/validation for the fresh-profile pilot fixture. See
// ./pilot-fresh.ts for the full module header (provisioning authority,
// required-env documentation, identity-prefix rationale) — this file holds
// only the pure env/identity primitives split out to keep files under the
// repo's file-size budget. No behavior differs from the pre-split module.

import { createHash, randomBytes } from "node:crypto";

import { assertStillVerified, assertVerifiedLiveEnvironment } from "../../../scripts/local/live-verification.mjs";

// PLAN.md (2026-11-22) Phase 0: the fresh profile is the one local stack that
// `pnpm db:bootstrap` builds from empty (every migration, 0152/0153 included),
// so the fixture binds to that stack's loopback ports. It replaced the separate
// 58421/58422 profile `terroir-rebuild-fresh-20260908-a2`.
export const FRESH_CANDIDATE = Object.freeze({
  project: "terroir-rebuild-local",
  apiPort: 58321,
  dbPort: 58322,
  ports: Object.freeze([58321, 58322]),
});

export const FRESH_ID_PREFIX = "f153a000";
export const RESERVED_ID_PREFIXES = Object.freeze([
  "f1538000",
  "f1538500",
  "f1539000",
  "c73",
]);

/**
 * True only if `prefix` cannot be confused with a reserved namespace in
 * either direction (neither is a prefix of the other). Exported so tests can
 * check both FRESH_ID_PREFIX and deliberately-colliding inputs, rather than
 * asserting on the constant alone.
 */
export function isDisjointFromReserved(prefix: string): boolean {
  return !RESERVED_ID_PREFIXES.some(
    (reserved) => prefix.startsWith(reserved) || reserved.startsWith(prefix),
  );
}

const REQUIRED_ENV_VARS = [
  "FRESH_CANDIDATE_API_URL",
  "FRESH_CANDIDATE_DB_URL",
  "FRESH_CANDIDATE_DB_OWNER_ROLE",
  "FRESH_CANDIDATE_DB_NAME",
  "FRESH_CANDIDATE_PUBLISHABLE_KEY",
  "FRESH_CANDIDATE_SERVICE_ROLE_KEY",
] as const;
type RequiredEnvVar = (typeof REQUIRED_ENV_VARS)[number];

export type FreshRuntime = {
  apiUrl: string;
  dbUrl: string;
  dbOwnerRole: string;
  dbName: string;
  publishableKey: string;
  serviceRoleKey: string;
};

/**
 * The runner's whole record as this suite first read it: every later check compares
 * the complete issued identity (marker, runner pid and start time, URLs, cluster,
 * network, containers, issue time) against it.
 */
export type Verification = {
  nonce: string; systemIdentifier: string; pid: number; pidStartedAt: string; apiUrl: string; dbUrl: string;
  networkId: string; containers: Record<string, { id: string; startedAt: string }>; issuedAt: string;
};
export type VerifiedRuntime = FreshRuntime & { verification: Verification };
/** Where an owner statement may run: the verified URL, owner role and cluster. */
export type OwnerTarget = { dbUrl: string; ownerRole: string; systemIdentifier: string };
/** Injection points for the guard tests; production calls pass nothing. */
export type GuardOptions = {
  env?: Record<string, string | undefined>;
  alive?: (pid: number) => boolean;
  started?: (pid: number) => string | null;
  /** docker inspect: a container by name, or the data volume with kind "volume". */
  inspect?: (name: string, kind?: string) => unknown;
};

/** The runner-process checks of `options`, for the guard module. */
function processChecks(options: GuardOptions) {
  return { ...(options.alive ? { alive: options.alive } : {}), ...(options.started ? { started: options.started } : {}) };
}

export type PilotFreshActorName =
  | "a1" | "a1Cost" | "a2" | "b1" | "revoked" | "noGrant" | "agent";

export type Actor = { id: string; email: string; password: string };

// The canonical IPv4 loopback address only: "localhost" can resolve to ::1,
// where another process may listen on the same port number.
const LOOPBACK_HOST = "127.0.0.1";
const API_URL = `http://${LOOPBACK_HOST}:${FRESH_CANDIDATE.apiPort}`;

/**
 * Parses a Postgres connection string strictly enough to check host, port,
 * user and database name without ever needing to log the password. Returns
 * null for anything malformed rather than throwing, so callers can produce
 * one uniform REFUSING error.
 */
// Requires the `user:password@` form (the password segment itself may be
// empty, but the colon must be present) rather than accepting a bare
// `user@host` connection string. That is a deliberate choice, not an
// oversight: every fresh-profile connection string this fixture has seen
// documented (e.g. the retained candidate's postgresql://postgres:postgres@...)
// uses this form, and requiring it here catches a copy-pasted-and-trimmed
// URL rather than silently accepting a shape nothing in this repo produces.
function parseDbUrl(
  dbUrl: string,
): { host: string; port: string; user: string; database: string } | null {
  const match = dbUrl.match(
    /^postgres(?:ql)?:\/\/([^:@/\s]+):[^@/\s]*@([^:/\s]+):(\d+)\/([^/?#\s]+)$/,
  );
  if (!match) return null;
  const [, user, host, port, database] = match;
  return { host, port, user, database };
}

/** Validates one already-read env snapshot. Pure — no process.env access. */
export function parseFreshRuntimeEnv(
  env: Readonly<Partial<Record<RequiredEnvVar, string | undefined>>>,
): FreshRuntime {
  const missing = REQUIRED_ENV_VARS.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Fresh pilot fixture is missing required env var(s): ${missing.join(", ")}.`,
    );
  }
  const apiUrl = env.FRESH_CANDIDATE_API_URL as string;
  const dbUrl = env.FRESH_CANDIDATE_DB_URL as string;
  const dbOwnerRole = env.FRESH_CANDIDATE_DB_OWNER_ROLE as string;
  const dbName = env.FRESH_CANDIDATE_DB_NAME as string;
  const publishableKey = env.FRESH_CANDIDATE_PUBLISHABLE_KEY as string;
  const serviceRoleKey = env.FRESH_CANDIDATE_SERVICE_ROLE_KEY as string;
  if (apiUrl !== API_URL) {
    throw new Error(
      `REFUSING: FRESH_CANDIDATE_API_URL must be the exact fresh profile API on 127.0.0.1 port ${FRESH_CANDIDATE.apiPort}.`,
    );
  }
  const parsedDbUrl = parseDbUrl(dbUrl);
  if (
    !parsedDbUrl ||
    parsedDbUrl.host !== LOOPBACK_HOST ||
    parsedDbUrl.port !== String(FRESH_CANDIDATE.dbPort) ||
    parsedDbUrl.user !== dbOwnerRole ||
    parsedDbUrl.database !== dbName
  ) {
    throw new Error(
      `REFUSING: FRESH_CANDIDATE_DB_URL must be a Postgres connection string to 127.0.0.1 on port ${FRESH_CANDIDATE.dbPort} authenticating as FRESH_CANDIDATE_DB_OWNER_ROLE against FRESH_CANDIDATE_DB_NAME.`,
    );
  }
  if (!publishableKey || !serviceRoleKey) {
    throw new Error("Fresh pilot fixture is missing a required API key.");
  }
  return { apiUrl, dbUrl, dbOwnerRole, dbName, publishableKey, serviceRoleKey };
}

/**
 * Whether a live suite should run. False for an ordinary run (no live
 * variables). Throws when live variables arrive without the verification
 * marker `pnpm verify:phase` issues after checking the stack, so a suite handed
 * those variables any other way fails instead of skipping or writing.
 */
export function liveRunRequested(
  env: Record<string, string | undefined> = process.env,
  options: GuardOptions = {},
): boolean {
  return Boolean(assertVerifiedLiveEnvironment(env, processChecks(options))) && env.RUN_PILOT_FRESH_LIVE_TESTS === "1";
}

/**
 * Reads and validates the live environment. Fails closed if unset/invalid, and
 * refuses unless `pnpm verify:phase` verified this stack for this run. The
 * result carries the runner's marker and cluster id for every later check.
 */
export function loadFreshRuntimeEnv(options: GuardOptions = {}): VerifiedRuntime {
  const env = options.env ?? process.env;
  const record = assertVerifiedLiveEnvironment(env, processChecks(options)) as Verification | false;
  if (!record) {
    throw new Error("REFUSING: the fresh pilot fixture needs the live environment from pnpm verify:phase.");
  }
  const runtime = parseFreshRuntimeEnv({
    FRESH_CANDIDATE_API_URL: env.FRESH_CANDIDATE_API_URL,
    FRESH_CANDIDATE_DB_URL: env.FRESH_CANDIDATE_DB_URL,
    FRESH_CANDIDATE_DB_OWNER_ROLE: env.FRESH_CANDIDATE_DB_OWNER_ROLE,
    FRESH_CANDIDATE_DB_NAME: env.FRESH_CANDIDATE_DB_NAME,
    FRESH_CANDIDATE_PUBLISHABLE_KEY: env.FRESH_CANDIDATE_PUBLISHABLE_KEY,
    FRESH_CANDIDATE_SERVICE_ROLE_KEY: env.FRESH_CANDIDATE_SERVICE_ROLE_KEY,
  });
  return { ...runtime, verification: record };
}

/**
 * Checks the runner's record again (marker, live lock holder, URLs, unchanged
 * cluster id) and returns where an owner statement may run. Call it right
 * before each statement; the statement itself checks the cluster again.
 */
export function ownerTargetFor(runtime: VerifiedRuntime, options: GuardOptions = {}): OwnerTarget {
  assertStillVerified(options.env ?? process.env, runtime.verification, processChecks(options));
  return { dbUrl: runtime.dbUrl, ownerRole: runtime.dbOwnerRole, systemIdentifier: runtime.verification.systemIdentifier };
}

/**
 * Before each mutating HTTP request: the same record checks, plus both containers
 * must still be the ones the runner inspected. This is a check made just before the
 * request, not a transaction around it.
 */
export function assertHttpStillVerified(runtime: VerifiedRuntime, options: GuardOptions = {}): void {
  assertStillVerified(options.env ?? process.env, runtime.verification, {
    containers: true,
    ...processChecks(options),
    ...(options.inspect ? { inspect: options.inspect } : {}),
  });
}

/** Deterministic-per-run, disjoint-prefixed synthetic UUID. Exported for tests. */
export function freshId(runId: string, label: string): string {
  const hash = createHash("sha256").update(`${runId}:${label}`).digest("hex");
  return [
    FRESH_ID_PREFIX,
    hash.slice(0, 4),
    hash.slice(4, 8),
    hash.slice(8, 12),
    hash.slice(12, 24),
  ].join("-");
}

export const NAMES: readonly PilotFreshActorName[] = Object.freeze(["a1", "a1Cost", "a2", "b1", "revoked", "noGrant", "agent"]);

export type ProvisioningIds = {
  groupId: string;
  businesses: { a: string; b: string };
  venues: { a1: string; a2: string; b1: string };
  actorRowIds: Record<PilotFreshActorName, string>;
  /** The one approved product this run publishes into business A / venue A1. */
  catalog: { producerId: string; wineId: string; releaseId: string; packageId: string; approvalId: string };
};

/** Every id the provisioning transaction inserts, derived from the run id alone. */
export function provisioningIds(runId: string): ProvisioningIds {
  return {
    groupId: freshId(runId, "group"),
    businesses: { a: freshId(runId, "business-a"), b: freshId(runId, "business-b") },
    venues: { a1: freshId(runId, "venue-a1"), a2: freshId(runId, "venue-a2"), b1: freshId(runId, "venue-b1") },
    actorRowIds: Object.fromEntries(NAMES.map((name) => [name, freshId(runId, `actor-${name}`)])) as Record<PilotFreshActorName, string>,
    catalog: {
      producerId: freshId(runId, "producer-foucault"),
      wineId: freshId(runId, "wine-clos-rougeard"),
      releaseId: freshId(runId, "release-clos-rougeard-2019"),
      packageId: freshId(runId, "package-clos-rougeard-2019-750"),
      approvalId: freshId(runId, "approval-clos-rougeard-2019-750"),
    },
  };
}

export const newRunId = () => `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
export const newPassword = () => `Terroir1-${randomBytes(24).toString("base64url")}!`;

/** The deterministic email of one fixture signup: the durable proof a user is this run's. */
export function fixtureEmail(runId: string, name: string): string {
  return `pilot-fresh-${runId}-${name.toLowerCase()}@example.test`;
}

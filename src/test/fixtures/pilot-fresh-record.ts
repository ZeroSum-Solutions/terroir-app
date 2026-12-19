// The run record of the fresh pilot fixture: what a later cleanup needs, without
// passwords. A record can come back from disk (`pnpm agent:viewer cleanup`), so it is
// trusted for nothing it cannot prove:
//
//   - parseRunRecord takes the exact shape and no extra key, recomputes every
//     deterministic id from the run id, and refuses a record written against
//     another cluster than the one this process verified;
//   - buildRecordCheckSql runs first inside each cleanup transaction and raises
//     FRESH_RECORD_MISMATCH, so nothing changes, unless every target that still
//     exists is the synthetic identity this run made: each Auth user carries the
//     run's deterministic email, each actor row points at its recorded user, and
//     each signup restaurant has the run's name and no member but its own user.
//     A target that is gone counts as done, which is what makes cleanup retryable.

import { signupRestaurantName } from "./pilot-fresh-cleanup-sql";
import {
  NAMES, fixtureEmail, provisioningIds, type PilotFreshActorName, type ProvisioningIds,
} from "./pilot-fresh-env";
import { sqlLiteral } from "./pilot-fresh-sql";

export { NAMES, fixtureEmail, provisioningIds };

/** Prefix of the error a record check raises. */
export const RECORD_MISMATCH_MARKER = "FRESH_RECORD_MISMATCH";

export type PilotFreshRunRecord = {
  runId: string;
  /** The cluster the run was provisioned on, as the runner verified it. */
  systemIdentifier: string;
  authUserIds: Record<PilotFreshActorName, string>;
  /** The restaurant handle_new_user() gave each signup, read in the owner session right after it. */
  signupRestaurantIds: Record<PilotFreshActorName, string>;
  ids: ProvisioningIds;
};

const RUN_ID = /^[0-9a-z]{1,12}-[0-9a-f]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CLUSTER = /^[0-9]{1,20}$/;

function refuse(reason: string): never {
  throw new Error(`REFUSING: the fresh pilot run record ${reason}; nothing was changed.`);
}

function exactKeys(value: unknown, keys: readonly string[], where: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) refuse(`has no object at ${where}`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i])) {
    refuse(`has keys [${actual.join(", ")}] at ${where}, not [${expected.join(", ")}]`);
  }
  return value as Record<string, unknown>;
}

function uuidsByName(value: unknown, where: string): Record<PilotFreshActorName, string> {
  const object = exactKeys(value, NAMES, where);
  for (const name of NAMES) {
    if (typeof object[name] !== "string" || !UUID.test(object[name] as string)) refuse(`has no lowercase uuid at ${where}.${name}`);
  }
  return object as Record<PilotFreshActorName, string>;
}

/** Sorted-key JSON, so two id trees compare by value. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
}

/**
 * Validates a record strictly and binds it to the verified cluster. Takes unknown
 * input on purpose: a record read from disk is checked exactly like one in memory.
 */
export function parseRunRecord(value: unknown, systemIdentifier: string): PilotFreshRunRecord {
  const record = exactKeys(value, ["runId", "systemIdentifier", "authUserIds", "signupRestaurantIds", "ids"], "the top level");
  const { runId } = record;
  if (typeof runId !== "string" || !RUN_ID.test(runId)) refuse("has no run id of this fixture's form");
  if (typeof record.systemIdentifier !== "string" || !CLUSTER.test(record.systemIdentifier)) refuse("names no cluster");
  if (record.systemIdentifier !== systemIdentifier) {
    refuse(`belongs to cluster ${record.systemIdentifier}, not the verified cluster ${systemIdentifier}`);
  }
  const authUserIds = uuidsByName(record.authUserIds, "authUserIds");
  const signupRestaurantIds = uuidsByName(record.signupRestaurantIds, "signupRestaurantIds");
  const all = [...Object.values(authUserIds), ...Object.values(signupRestaurantIds)];
  if (new Set(all).size !== all.length) refuse("repeats an id");
  if (canonical(record.ids) !== canonical(provisioningIds(runId))) refuse("holds ids that its run id does not produce");
  return { runId, systemIdentifier, authUserIds, signupRestaurantIds, ids: provisioningIds(runId) };
}

/**
 * The first statement of every cleanup transaction (see the header). Raises
 * FRESH_RECORD_MISMATCH naming each inconsistent target; deletes nothing.
 */
export function buildRecordCheckSql(record: PilotFreshRunRecord): string {
  const rows = NAMES.map((name) => `(${[
    sqlLiteral(name),
    `${sqlLiteral(record.authUserIds[name])}::uuid`,
    sqlLiteral(fixtureEmail(record.runId, name)),
    `${sqlLiteral(record.ids.actorRowIds[name])}::uuid`,
    `${sqlLiteral(record.signupRestaurantIds[name])}::uuid`,
    sqlLiteral(signupRestaurantName(record.runId, name)),
  ].join(", ")})`).join(",\n    ");
  return `
DO $record_check$
DECLARE
  problems text;
BEGIN
  WITH expected(name, user_id, email, actor_id, restaurant_id, restaurant_name) AS (VALUES
    ${rows}
  )
  SELECT string_agg(problem, ', ' ORDER BY problem) INTO problems FROM (
    SELECT e.name || ': Auth user has another email' AS problem
      FROM expected e JOIN auth.users u ON u.id = e.user_id
      WHERE u.email IS DISTINCT FROM e.email
    UNION ALL
    SELECT e.name || ': actor row points at another user'
      FROM expected e JOIN public.actors a ON a.id = e.actor_id
      WHERE a.auth_user_id IS NOT NULL AND a.auth_user_id <> e.user_id
    UNION ALL
    SELECT e.name || ': signup restaurant has another name'
      FROM expected e JOIN public.restaurants r ON r.id = e.restaurant_id
      WHERE r.name IS DISTINCT FROM e.restaurant_name
    UNION ALL
    SELECT DISTINCT e.name || ': signup restaurant has another member'
      FROM expected e JOIN public.memberships m ON m.restaurant_id = e.restaurant_id
      WHERE m.user_id <> e.user_id
  ) found;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION '${RECORD_MISMATCH_MARKER}: %', problems;
  END IF;
END
$record_check$;`.trim();
}

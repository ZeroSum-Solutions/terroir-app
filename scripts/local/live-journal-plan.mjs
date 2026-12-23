// What one undo journal entry may say, and the one conditional statement that undoes
// it. Split from live-journal.mjs (files and replay) to keep both under the budget.
//
// Invariant: an undo changes a row only while that row, LOCKED in the undo's own
// transaction, still holds the exact value the change set. Every value is exact: a
// boolean, a uuid, or a timestamp in microseconds (UTC); never "enabled"/"disabled".
// Each restoring UPDATE also carries the changed value in its WHERE clause and must
// touch exactly one row, so a value changed in between can never be overwritten.
//
// Outcomes, per entry, inside the replay transaction:
//   absent    every row the entry names is gone (nothing to restore);
//   partial   some of its rows are gone: LIVE_JOURNAL_PARTIAL, nothing restored;
//   foreign   a row is not the fixture run's: LIVE_JOURNAL_FOREIGN;
//   restored  the rows held the changed value and now hold the prior one;
//   kept      a grant_revoked entry whose grant holds the recorded revocation: 0152
//             makes a revocation immutable for every role, so it is never undone,
//             only accounted for (never counted as restored);
//   already   the rows already hold the prior value;
//   conflict  any other value: LIVE_JOURNAL_CONFLICT.
// "restored", "kept" and "already" are counted in transaction-local settings, which the
// replay reads back before it commits (OUTCOME_SQL).
import { createHash } from "node:crypto";

import { FIXTURE_ID_BLOCK } from "./live-verification.mjs";

export const JOURNAL_VERSION = 3;
const IN_BLOCK = new RegExp(`^${FIXTURE_ID_BLOCK}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUN_ID = /^[0-9a-z]{1,12}-[0-9a-f]{12}$/;
const SEQ = /^[0-9]{1,30}$/;
/** An exact timestamp as the database prints it through EXACT_TS: UTC, microseconds. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const FLAGS = ["can_service", "can_count", "can_manage_places", "can_place_sealed"];
/** The fixture's actor names; pinned to src/test/fixtures/pilot-fresh-env.ts NAMES by a contract. */
export const FIXTURE_ACTORS = ["a1", "a1Cost", "a2", "b1", "revoked", "noGrant", "agent"];

/** A timestamp in the journal's exact form; the change must set exactly this value. */
export function journalTimestamp(date = new Date()) {
  return date.toISOString().replace(/Z$/, "000Z");
}

/** The SQL text of a timestamptz column in the journal's exact form ('null' when null). */
const exactTs = (column) => `coalesce(to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'null')`;

/** The fixture's deterministic id (pilot-fresh-env.ts freshId), recomputed here. */
export function fixtureId(runId, label) {
  const hash = createHash("sha256").update(`${runId}:${label}`).digest("hex");
  return [FIXTURE_ID_BLOCK, hash.slice(0, 4), hash.slice(4, 8), hash.slice(8, 12), hash.slice(12, 24)].join("-");
}

function refuse(reason) {
  throw new Error(`REFUSING: live journal entry ${reason}.`);
}

function uuid(value, what) {
  if (typeof value !== "string" || !UUID.test(value)) refuse(`${what} must be a lowercase uuid`);
  return value;
}

function inBlock(value, what) {
  if (typeof value !== "string" || !IN_BLOCK.test(value)) refuse(`${what} must be a uuid in the ${FIXTURE_ID_BLOCK} fixture block`);
  return value;
}

function timestamp(value, what) {
  if (typeof value !== "string" || !TIMESTAMP.test(value) || Number.isNaN(Date.parse(value))) {
    refuse(`${what} must be an exact UTC timestamp with microseconds`);
  }
  return value;
}

function exactKeys(entry, keys) {
  const actual = Object.keys(entry).sort();
  const expected = [...keys, "kind", "runId", "seq", "systemIdentifier", "recordedAt", "version"].sort();
  if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i])) {
    refuse(`${entry.kind} has keys [${actual.join(", ")}], not [${expected.join(", ")}]`);
  }
}

const runActors = (runId) => FIXTURE_ACTORS.map((name) => fixtureId(runId, `actor-${name}`));
const runBusinesses = (runId) => [fixtureId(runId, "business-a"), fixtureId(runId, "business-b")];
const list = (ids) => ids.map((id) => `'${id}'`).join(", ");
/** Counts the named rows and locks them until the replay transaction ends. */
const lockCount = (table, ids) => `(SELECT count(*) FROM (SELECT 1 FROM public.${table} WHERE id IN (${list(ids)}) FOR UPDATE) AS locked)`;

/**
 * Validates one entry and returns what its undo needs. Kinds (each with prior and changed):
 *  - grant_flags: { grantId, prior: {flag: bool}, changed: {flag: bool} } (same flags)
 *  - place_active: { placeId, tenantId, prior: bool, changed: bool } (the database makes
 *    place ids, so the place is bound to its fixture business)
 *  - business_grant: { grantId, revokedBy, prior: timestamp, changed: null }: the grant was
 *    inserted active with granted_at = prior; undo revokes it at exactly that time
 *  - grant_revoked: { grantId, revokedBy, prior: null, changed: timestamp }: a grant of the
 *    run revoked at exactly `changed` by a run actor; not restorable (kept, see the header)
 *  - actor_swap: { from, to, prior: { from: uuid, to: uuid }, changed: { from: null, to: prior.from } }
 *  - actor_disabled: { actorId, prior: null, changed: timestamp }
 *  - tenant_archived: { tenantId, prior: null, changed: timestamp }
 * @param {Record<string, any>} entry
 */
export function plan(entry) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) refuse("is not an object");
  const { runId } = entry;
  if (entry.version !== JOURNAL_VERSION || typeof runId !== "string" || !RUN_ID.test(runId) ||
      typeof entry.seq !== "string" || !SEQ.test(entry.seq)) {
    refuse(`is not a version ${JOURNAL_VERSION} entry with a run id and sequence (an old-format entry)`);
  }
  const actors = runActors(runId);
  const ofRun = (id, what) => { if (!actors.includes(inBlock(id, what))) refuse(`${what} is not an actor of run ${runId}`); return id; };
  switch (entry.kind) {
    case "grant_flags": {
      exactKeys(entry, ["grantId", "prior", "changed"]);
      const grant = inBlock(entry.grantId, "grantId");
      const flags = Object.keys(entry.prior ?? {}).sort();
      const same = flags.join() === Object.keys(entry.changed ?? {}).sort().join();
      if (flags.length === 0 || !same || flags.some((flag) => !FLAGS.includes(flag) ||
          typeof entry.prior[flag] !== "boolean" || typeof entry.changed[flag] !== "boolean")) {
        refuse("grant_flags needs the same raisable flags in prior and changed, with boolean values");
      }
      return {
        values: flags.map((flag) => `scope_grants.${flag}:${grant}`),
        what: `grant ${grant}`,
        present: lockCount("scope_grants", [grant]), rows: 1,
        bound: `EXISTS (SELECT 1 FROM public.scope_grants WHERE id = '${grant}' AND actor_id IN (${list(actors)}))`,
        current: `(SELECT concat_ws('|', ${flags.map((flag) => `${flag}::text`).join(", ")}) FROM public.scope_grants WHERE id = '${grant}')`,
        changed: flags.map((flag) => String(entry.changed[flag])).join("|"),
        prior: flags.map((flag) => String(entry.prior[flag])).join("|"),
        restore: [`UPDATE public.scope_grants SET ${flags.map((flag) => `${flag} = ${entry.prior[flag]}`).join(", ")}
      WHERE id = '${grant}' AND ${flags.map((flag) => `${flag} = ${entry.changed[flag]}`).join(" AND ")};`],
      };
    }
    case "place_active": {
      exactKeys(entry, ["placeId", "tenantId", "prior", "changed"]);
      const place = uuid(entry.placeId, "placeId");
      const tenant = inBlock(entry.tenantId, "tenantId");
      if (!runBusinesses(runId).includes(tenant)) refuse(`tenantId is not a business of run ${runId}`);
      if (typeof entry.prior !== "boolean" || typeof entry.changed !== "boolean") {
        refuse("place_active needs boolean prior and changed values");
      }
      return {
        values: [`custody_locations.active:${place}`],
        what: `place ${place}`,
        present: lockCount("custody_locations", [place]), rows: 1,
        bound: `EXISTS (SELECT 1 FROM public.custody_locations WHERE id = '${place}' AND tenant_id = '${tenant}')`,
        current: `(SELECT active::text FROM public.custody_locations WHERE id = '${place}')`,
        changed: String(entry.changed),
        prior: String(entry.prior),
        restore: [`UPDATE public.custody_locations SET active = ${entry.prior}
      WHERE id = '${place}' AND tenant_id = '${tenant}' AND active = ${entry.changed};`],
      };
    }
    case "business_grant": {
      exactKeys(entry, ["grantId", "revokedBy", "prior", "changed"]);
      const grant = inBlock(entry.grantId, "grantId");
      const by = ofRun(entry.revokedBy, "revokedBy");
      const at = timestamp(entry.prior, "prior (the grant's granted_at and its revocation time)");
      if (entry.changed !== null) refuse("business_grant changes revoked_at to null (an active grant)");
      return {
        values: [`scope_grants.revoked_at:${grant}`],
        what: `business grant ${grant}`,
        present: lockCount("scope_grants", [grant]), rows: 1,
        bound: `EXISTS (SELECT 1 FROM public.scope_grants WHERE id = '${grant}' AND scope_kind = 'business_all' AND actor_id IN (${list(actors)}))`,
        current: `(SELECT ${exactTs("revoked_at")} || '|' || coalesce(revoked_by_actor_id::text, 'null') FROM public.scope_grants WHERE id = '${grant}')`,
        changed: "null|null",
        prior: `${at}|${by}`,
        restore: [`UPDATE public.scope_grants SET revoked_at = '${at}'::timestamptz, revoked_by_actor_id = '${by}'
      WHERE id = '${grant}' AND revoked_at IS NULL AND revoked_by_actor_id IS NULL;`],
      };
    }
    case "grant_revoked": {
      exactKeys(entry, ["grantId", "revokedBy", "prior", "changed"]);
      const grant = inBlock(entry.grantId, "grantId");
      const by = ofRun(entry.revokedBy, "revokedBy");
      if (entry.prior !== null) refuse("grant_revoked revokes an active grant (prior null)");
      const at = timestamp(entry.changed, "changed (the revocation time)");
      return {
        values: [`scope_grants.revoked_at:${grant}`],
        what: `revoked grant ${grant}`,
        present: lockCount("scope_grants", [grant]), rows: 1,
        bound: `EXISTS (SELECT 1 FROM public.scope_grants WHERE id = '${grant}' AND actor_id IN (${list(actors)}))`,
        current: `(SELECT ${exactTs("revoked_at")} || '|' || coalesce(revoked_by_actor_id::text, 'null') FROM public.scope_grants WHERE id = '${grant}')`,
        changed: `${at}|${by}`,
        prior: "null|null",
        restore: [],
        kept: true,
      };
    }
    case "actor_swap": {
      exactKeys(entry, ["from", "to", "prior", "changed"]);
      const from = ofRun(entry.from, "from");
      const to = ofRun(entry.to, "to");
      const prior = { from: uuid(entry.prior?.from, "prior.from"), to: uuid(entry.prior?.to, "prior.to") };
      if (from === to || prior.from === prior.to || entry.changed?.from !== null || entry.changed?.to !== prior.from ||
          Object.keys(entry.prior).length !== 2 || Object.keys(entry.changed).length !== 2) {
        refuse("actor_swap moves prior.from's account from actor `from` to actor `to`");
      }
      const account = (id) => `coalesce((SELECT auth_user_id::text FROM public.actors WHERE id = '${id}'), 'null')`;
      return {
        values: [`actors.auth_user_id:${from}`, `actors.auth_user_id:${to}`],
        what: `actors ${from} and ${to}`,
        present: lockCount("actors", [from, to]), rows: 2,
        // Both accounts must still exist: a swap pair with one side gone is refused, not skipped.
        complete: `(SELECT count(*) FROM auth.users WHERE id IN ('${prior.from}', '${prior.to}')) = 2`,
        bound: `(SELECT count(*) FROM auth.users WHERE id IN ('${prior.from}', '${prior.to}')
    AND email LIKE 'pilot-fresh-${runId}-%@example.test') = 2`,
        current: `(${account(from)} || '|' || ${account(to)})`,
        changed: `null|${prior.from}`,
        prior: `${prior.from}|${prior.to}`,
        restore: [
          `UPDATE public.actors SET auth_user_id = '${prior.to}' WHERE id = '${to}' AND auth_user_id = '${prior.from}';`,
          `UPDATE public.actors SET auth_user_id = '${prior.from}' WHERE id = '${from}' AND auth_user_id IS NULL;`,
        ],
      };
    }
    case "actor_disabled":
    case "tenant_archived": {
      const actor = entry.kind === "actor_disabled";
      const field = actor ? "actorId" : "tenantId";
      exactKeys(entry, [field, "prior", "changed"]);
      const id = actor ? ofRun(entry.actorId, "actorId") : inBlock(entry.tenantId, "tenantId");
      if (!actor && !runBusinesses(runId).includes(id)) refuse(`tenantId is not a business of run ${runId}`);
      if (entry.prior !== null) refuse(`${entry.kind} changes a null ${actor ? "disabled_at" : "archived_at"}`);
      const at = timestamp(entry.changed, "changed");
      const [table, column] = actor ? ["actors", "disabled_at"] : ["tenants", "archived_at"];
      return {
        values: [`${table}.${column}:${id}`],
        what: `${actor ? "actor" : "business"} ${id}`,
        present: lockCount(table, [id]), rows: 1,
        bound: "true",
        current: `(SELECT ${exactTs(column)} FROM public.${table} WHERE id = '${id}')`,
        changed: at,
        prior: "null",
        restore: [`UPDATE public.${table} SET ${column} = NULL WHERE id = '${id}' AND ${column} = '${at}'::timestamptz;`],
      };
    }
    default:
      return refuse("has an unknown kind");
  }
}

/** Adds one to a transaction-local counter. */
const bump = (name) => `PERFORM set_config('terroir.journal_${name}', (coalesce(nullif(current_setting('terroir.journal_${name}', true), ''), '0')::int + 1)::text, true);`;

const counter = (name) => `coalesce(nullif(current_setting('terroir.journal_${name}', true), ''), '0')`;
/** Reads the counters back inside the replay transaction: `LIVE_JOURNAL_OUTCOME|<restored>|<already>|<kept>`. */
export const OUTCOME_SQL = `SELECT 'LIVE_JOURNAL_OUTCOME|' || ${counter("restored")}
  || '|' || ${counter("already")} || '|' || ${counter("kept")};`;

/**
 * The conditional statement that undoes one entry (see the header).
 * @param {Record<string, any>} entry
 */
export function undoStatement(entry) {
  const step = plan(entry);
  const guarded = step.restore.map((statement) => `${statement}
    GET DIAGNOSTICS touched = ROW_COUNT;
    IF touched <> 1 THEN
      RAISE EXCEPTION 'LIVE_JOURNAL_CONFLICT: ${step.what} changed while it was being restored';
    END IF;`).join("\n    ");
  return `DO $undo$
DECLARE
  present bigint;
  current_value text;
  touched bigint;
BEGIN
  present := ${step.present};
  IF present = 0 THEN
    RETURN;
  END IF;
  IF present <> ${step.rows}${step.complete ? ` OR NOT (${step.complete})` : ""} THEN
    RAISE EXCEPTION 'LIVE_JOURNAL_PARTIAL: only part of ${step.what} remains; nothing was restored';
  END IF;
  IF NOT (${step.bound}) THEN
    RAISE EXCEPTION 'LIVE_JOURNAL_FOREIGN: ${step.what} is not a row of fixture run ${entry.runId}';
  END IF;
  current_value := ${step.current};
  IF current_value = '${step.changed}' THEN
    ${step.kept ? `-- Not restorable: the change stays and is counted as kept.
    ${bump("kept")}` : `${guarded}
    ${bump("restored")}`}
  ELSIF current_value = '${step.prior}' THEN
    ${bump("already")}
  ELSE
    RAISE EXCEPTION 'LIVE_JOURNAL_CONFLICT: ${step.what} is %, neither the changed value nor the prior value', current_value;
  END IF;
END
$undo$;`;
}

// The undo journal for state a live suite switches on purpose and puts back itself.
//
// A suite records one entry BEFORE it changes a row: the fixture run the row belongs
// to, a sequence number, which row, the value it had (prior) and the value the change
// sets (changed), and the cluster it is on. It deletes the entry only after its own
// restore committed. A worker that is killed in between leaves the entry, and
// `pnpm verify:phase` replays it under the stack lock, inside one transaction that
// first checks the cluster.
//
// Replay is conditional, newest entry first (undo order). For each entry, inside the
// transaction: a row that is gone has nothing to restore; a row that is not the
// fixture run's refuses the replay; a row still at the changed value is put back to
// prior; a row already at prior is left alone; any other value refuses the replay,
// since something else changed it since. Two pending entries on the same value refuse
// the replay before anything runs, naming both files. Entries of the old format
// (without a run id and sequence) are refused, naming the file.
//
// The journal lives beside the lock directory, not in it: releasing the lock (or
// clearing a stale one by hand) removes that directory, which is exactly when an
// interrupted run's entries are needed.
//
// Entries are data, never SQL. Every kind and key is closed, every id the fixture
// makes must be a uuid of the fixture run (recomputed here from the run id, or
// checked in SQL against the run's actors), every value is a boolean, a uuid or a
// closed word, and the statements are built here from those fields.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { FIXTURE_ID_BLOCK, clusterGuardSql } from "./live-verification.mjs";

export const JOURNAL_VERSION = 2;
const IN_BLOCK = new RegExp(`^${FIXTURE_ID_BLOCK}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUN_ID = /^[0-9a-z]{1,12}-[0-9a-f]{12}$/;
const SEQ = /^[0-9]{1,30}$/;
const ENTRY_FILE = /^[0-9a-f-]{36}\.json$/;
const FLAGS = ["can_service", "can_count"];
/** The fixture's actor names; pinned to src/test/fixtures/pilot-fresh-env.ts NAMES by a contract. */
export const FIXTURE_ACTORS = ["a1", "a1Cost", "a2", "b1", "revoked", "noGrant", "agent"];

/** @param {string} home */
export function journalDirFor(home) {
  if (!home || !home.startsWith("/")) throw new Error("REFUSING: HOME must be an absolute path for the live journal.");
  return resolve(home, ".cache/terroir-rebuild", "live-journal");
}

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

function exactKeys(entry, keys) {
  const actual = Object.keys(entry).sort();
  const expected = [...keys, "kind", "runId", "seq", "systemIdentifier", "recordedAt", "version"].sort();
  if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i])) {
    refuse(`${entry.kind} has keys [${actual.join(", ")}], not [${expected.join(", ")}]`);
  }
}

const runActors = (runId) => FIXTURE_ACTORS.map((name) => fixtureId(runId, `actor-${name}`));
const runBusinesses = (runId) => [fixtureId(runId, "business-a"), fixtureId(runId, "business-b")];
const literal = (value) => (value === null ? "null" : `'${value}'`);
const list = (ids) => ids.map((id) => `'${id}'`).join(", ");

/**
 * Validates one entry and returns what its undo needs: the values it touches (for the
 * conflict check) and the parts of its conditional statement.
 * Kinds (each with prior and changed):
 *  - grant_flags: { grantId, prior: {flag: bool}, changed: {flag: bool} } (same flags)
 *  - place_active: { placeId, tenantId, prior: bool, changed: bool } (the database makes
 *    place ids, so the place is bound to its fixture business)
 *  - business_grant: { grantId, revokedBy, prior: "revoked", changed: "active" }
 *  - actor_swap: { from, to, prior: { from: uuid, to: uuid }, changed: { from: null, to: prior.from } }
 *    (one account moves from actor `from` to actor `to`; undo is null, set, set)
 *  - actor_disabled: { actorId, prior: "enabled", changed: "disabled" }
 *  - tenant_archived: { tenantId, prior: "active", changed: "archived" }
 * @param {Record<string, any>} entry
 */
function plan(entry) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) refuse("is not an object");
  const { runId } = entry;
  if (entry.version !== JOURNAL_VERSION || typeof runId !== "string" || !RUN_ID.test(runId) ||
      typeof entry.seq !== "string" || !SEQ.test(entry.seq)) {
    refuse("has no version 2 run id and sequence (an old-format entry)");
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
        refuse("grant_flags needs the same can_service/can_count flags in prior and changed, with boolean values");
      }
      return {
        values: flags.map((flag) => `scope_grants.${flag}:${grant}`),
        what: `grant ${grant}`,
        exists: `EXISTS (SELECT 1 FROM public.scope_grants WHERE id = '${grant}')`,
        bound: `EXISTS (SELECT 1 FROM public.scope_grants WHERE id = '${grant}' AND actor_id IN (${list(actors)}))`,
        current: `(SELECT concat_ws('|', ${flags.map((flag) => `${flag}::text`).join(", ")}) FROM public.scope_grants WHERE id = '${grant}')`,
        changed: flags.map((flag) => String(entry.changed[flag])).join("|"),
        prior: flags.map((flag) => String(entry.prior[flag])).join("|"),
        restore: `UPDATE public.scope_grants SET ${flags.map((flag) => `${flag} = ${entry.prior[flag]}`).join(", ")} WHERE id = '${grant}';`,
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
        exists: `EXISTS (SELECT 1 FROM public.custody_locations WHERE id = '${place}')`,
        bound: `EXISTS (SELECT 1 FROM public.custody_locations WHERE id = '${place}' AND tenant_id = '${tenant}')`,
        current: `(SELECT active::text FROM public.custody_locations WHERE id = '${place}')`,
        changed: String(entry.changed),
        prior: String(entry.prior),
        restore: `UPDATE public.custody_locations SET active = ${entry.prior} WHERE id = '${place}' AND tenant_id = '${tenant}';`,
      };
    }
    case "business_grant": {
      exactKeys(entry, ["grantId", "revokedBy", "prior", "changed"]);
      const grant = inBlock(entry.grantId, "grantId");
      const by = ofRun(entry.revokedBy, "revokedBy");
      if (entry.prior !== "revoked" || entry.changed !== "active") refuse("business_grant goes from revoked (absent) to active");
      return {
        values: [`scope_grants.revoked_at:${grant}`],
        what: `business grant ${grant}`,
        exists: `EXISTS (SELECT 1 FROM public.scope_grants WHERE id = '${grant}')`,
        bound: `EXISTS (SELECT 1 FROM public.scope_grants WHERE id = '${grant}' AND scope_kind = 'business_all' AND actor_id IN (${list(actors)}))`,
        current: `(SELECT CASE WHEN revoked_at IS NULL THEN 'active' ELSE 'revoked' END FROM public.scope_grants WHERE id = '${grant}')`,
        changed: "active",
        prior: "revoked",
        restore: `UPDATE public.scope_grants SET revoked_at = now(), revoked_by_actor_id = '${by}' WHERE id = '${grant}' AND revoked_at IS NULL;`,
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
      // The actor ids are the run's (recomputed above); the two accounts must be the run's Auth users.
      return {
        values: [`actors.auth_user_id:${from}`, `actors.auth_user_id:${to}`],
        what: `actors ${from} and ${to}`,
        exists: `(SELECT count(*) FROM public.actors WHERE id IN ('${from}', '${to}')) = 2
    AND (SELECT count(*) FROM auth.users WHERE id IN ('${prior.from}', '${prior.to}')) = 2`,
        bound: `(SELECT count(*) FROM auth.users WHERE id IN ('${prior.from}', '${prior.to}')
    AND email LIKE 'pilot-fresh-${runId}-%@example.test') = 2`,
        current: `(${account(from)} || '|' || ${account(to)})`,
        changed: `null|${prior.from}`,
        prior: `${prior.from}|${prior.to}`,
        restore: [
          `UPDATE public.actors SET auth_user_id = NULL WHERE id = '${from}';`,
          `UPDATE public.actors SET auth_user_id = ${literal(prior.to)} WHERE id = '${to}';`,
          `UPDATE public.actors SET auth_user_id = ${literal(prior.from)} WHERE id = '${from}';`,
        ].join("\n    "),
      };
    }
    case "actor_disabled": {
      exactKeys(entry, ["actorId", "prior", "changed"]);
      const actor = ofRun(entry.actorId, "actorId");
      if (entry.prior !== "enabled" || entry.changed !== "disabled") refuse("actor_disabled goes from enabled to disabled");
      return {
        values: [`actors.disabled_at:${actor}`],
        what: `actor ${actor}`,
        exists: `EXISTS (SELECT 1 FROM public.actors WHERE id = '${actor}')`,
        bound: "true",
        current: `(SELECT CASE WHEN disabled_at IS NULL THEN 'enabled' ELSE 'disabled' END FROM public.actors WHERE id = '${actor}')`,
        changed: "disabled",
        prior: "enabled",
        restore: `UPDATE public.actors SET disabled_at = NULL WHERE id = '${actor}';`,
      };
    }
    case "tenant_archived": {
      exactKeys(entry, ["tenantId", "prior", "changed"]);
      const tenant = inBlock(entry.tenantId, "tenantId");
      if (!runBusinesses(runId).includes(tenant)) refuse(`tenantId is not a business of run ${runId}`);
      if (entry.prior !== "active" || entry.changed !== "archived") refuse("tenant_archived goes from active to archived");
      return {
        values: [`tenants.archived_at:${tenant}`],
        what: `business ${tenant}`,
        exists: `EXISTS (SELECT 1 FROM public.tenants WHERE id = '${tenant}')`,
        bound: "true",
        current: `(SELECT CASE WHEN archived_at IS NULL THEN 'active' ELSE 'archived' END FROM public.tenants WHERE id = '${tenant}')`,
        changed: "archived",
        prior: "active",
        restore: `UPDATE public.tenants SET archived_at = NULL WHERE id = '${tenant}';`,
      };
    }
    default:
      return refuse("has an unknown kind");
  }
}

/**
 * The conditional statement that undoes one entry (see the header): restore from the
 * changed value, leave the prior value, refuse anything else or a row of another run.
 * @param {Record<string, any>} entry
 */
export function undoStatement(entry) {
  const step = plan(entry);
  return `DO $undo$
DECLARE
  current_value text;
BEGIN
  IF NOT (${step.exists}) THEN
    RETURN;
  END IF;
  IF NOT (${step.bound}) THEN
    RAISE EXCEPTION 'LIVE_JOURNAL_FOREIGN: ${step.what} is not a row of fixture run ${entry.runId}';
  END IF;
  current_value := ${step.current};
  IF current_value = '${step.changed}' THEN
    ${step.restore}
  ELSIF current_value IS DISTINCT FROM '${step.prior}' THEN
    RAISE EXCEPTION 'LIVE_JOURNAL_CONFLICT: ${step.what} is %, neither the changed value nor the prior value', current_value;
  END IF;
END
$undo$;`;
}

/** One transaction: the cluster check first, then each undo statement in the given order. */
export function undoTransaction(entries, systemIdentifier) {
  return ["BEGIN;", clusterGuardSql(systemIdentifier), ...entries.map(undoStatement), "COMMIT;"].join("\n");
}

/**
 * A sequence number that orders entries across processes and reboots: wall-clock
 * nanoseconds at millisecond precision, and within one process always above the
 * last one issued. Two entries on one value are refused whatever their order, so the
 * order only decides which of two unrelated restores runs first.
 */
let lastSeq = 0n;
function nextSeq() {
  const now = BigInt(Date.now()) * 1_000_000n;
  lastSeq = now > lastSeq ? now : lastSeq + 1n;
  return lastSeq.toString();
}

/**
 * Suite side: record an entry before the change it undoes. Returns its id.
 * @param {string} home
 * @param {string} systemIdentifier the verified cluster the change is made on
 * @param {Record<string, any>} entry the kind's fields, prior, changed and runId
 */
export function recordUndo(home, systemIdentifier, entry) {
  const full = { ...entry, version: JOURNAL_VERSION, seq: nextSeq(), systemIdentifier, recordedAt: new Date().toISOString() };
  plan(full);
  clusterGuardSql(systemIdentifier);
  const dir = journalDirFor(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const staged = join(dir, `${id}.tmp`);
  writeFileSync(staged, `${JSON.stringify(full)}\n`, { mode: 0o600 });
  renameSync(staged, join(dir, `${id}.json`));
  return id;
}

/** Suite side: the restore committed; drop the entry. */
export function forgetUndo(home, id) {
  rmSync(join(journalDirFor(home), `${id}.json`), { force: true });
}

/** Every entry file with its parsed content. An unreadable entry refuses the run. */
export function readJournal(home) {
  const dir = journalDirFor(home);
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return names.filter((name) => ENTRY_FILE.test(name)).sort().map((name) => {
    try {
      return { name, entry: JSON.parse(readFileSync(join(dir, name), "utf8")) };
    } catch {
      throw new Error(`REFUSING: live journal entry ${name} is unreadable; inspect ${dir} by hand.`);
    }
  });
}

/**
 * Runner side, under the stack lock after the cluster check: validate every entry,
 * refuse two entries on one value, then replay this cluster's entries newest first
 * in one guarded transaction and remove them. Entries of another cluster are left in
 * place and counted, never applied.
 * @param {{ home: string, systemIdentifier: string, run: (sql: string) => string }} input
 */
export function replayJournal({ home, systemIdentifier, run }) {
  const all = readJournal(home);
  const dir = journalDirFor(home);
  const owners = new Map();
  for (const { name, entry } of all) {
    let step;
    try {
      step = plan(entry);
    } catch (error) {
      throw new Error(`${error.message} (${name} in ${dir}; inspect it by hand)`);
    }
    if (entry.systemIdentifier !== systemIdentifier) continue;
    for (const value of step.values) {
      if (owners.has(value)) throw new Error(`REFUSING: live journal entries ${owners.get(value)} and ${name} both change ${value}; inspect ${dir} by hand.`);
      owners.set(value, name);
    }
  }
  const mine = all.filter(({ entry }) => entry.systemIdentifier === systemIdentifier)
    .sort((a, b) => (BigInt(b.entry.seq) > BigInt(a.entry.seq) ? 1 : BigInt(b.entry.seq) < BigInt(a.entry.seq) ? -1 : 0));
  if (mine.length > 0) {
    run(undoTransaction(mine.map(({ entry }) => entry), systemIdentifier));
    for (const { name } of mine) rmSync(join(dir, name), { force: true });
  }
  const kinds = {};
  for (const { entry } of mine) kinds[entry.kind] = (kinds[entry.kind] ?? 0) + 1;
  return { replayed: mine.length, kinds, otherCluster: all.length - mine.length };
}

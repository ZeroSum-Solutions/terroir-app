// The undo journal for state a live suite switches on purpose and puts back itself.
//
// A suite records one entry BEFORE it changes a row: which row, the value it had and
// the cluster it is on. It deletes the entry only after its own restore committed. A
// worker that is killed in between leaves the entry, and `pnpm verify:phase` replays
// it under the stack lock, inside one transaction that first checks the cluster.
// Replay changes exactly the recorded rows back to the recorded values; nothing else.
//
// The journal lives beside the lock directory, not in it: releasing the lock (or
// clearing a stale one by hand) removes that directory, which is exactly when an
// interrupted run's entries are needed.
//
// Entries are data, never SQL. Every kind is closed, every id the fixture makes must
// be a uuid inside the fixture's id block (a place id, which the database makes, is
// bound to its fixture business instead), every prior value is a boolean, and the
// statements are built here from those fields.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { FIXTURE_ID_BLOCK, clusterGuardSql } from "./live-verification.mjs";

const IN_BLOCK = new RegExp(`^${FIXTURE_ID_BLOCK}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`);
const ENTRY_FILE = /^[0-9a-f-]{36}\.json$/;
const FLAGS = new Set(["can_service", "can_count"]);

/** @param {string} home */
export function journalDirFor(home) {
  if (!home || !home.startsWith("/")) throw new Error("REFUSING: HOME must be an absolute path for the live journal.");
  return resolve(home, ".cache/terroir-rebuild", "live-journal");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uuid(value, what) {
  if (typeof value !== "string" || !UUID.test(value)) throw new Error(`REFUSING: ${what} must be a lowercase uuid.`);
  return value;
}

function inBlock(value, what) {
  if (typeof value !== "string" || !IN_BLOCK.test(value)) {
    throw new Error(`REFUSING: ${what} must be a uuid in the ${FIXTURE_ID_BLOCK} fixture block.`);
  }
  return value;
}

/**
 * Validates one entry and returns the statement that undoes it.
 * Kinds:
 *  - grant_flags: { grantId, prior: { can_service?: boolean, can_count?: boolean } }
 *  - place_active: { placeId, tenantId, prior: boolean } (the database makes place ids,
 *    so the place is bound to its fixture business: the undo matches both)
 *  - business_grant: { grantId, revokedBy } (an inserted grant; undo revokes it)
 * @param {Record<string, any>} entry
 */
export function undoStatement(entry) {
  switch (entry?.kind) {
    case "grant_flags": {
      const grant = inBlock(entry.grantId, "grantId");
      const pairs = Object.entries(entry.prior ?? {});
      if (pairs.length === 0 || pairs.some(([flag, value]) => !FLAGS.has(flag) || typeof value !== "boolean")) {
        throw new Error("REFUSING: grant_flags needs can_service/can_count with boolean prior values.");
      }
      return `UPDATE public.scope_grants SET ${pairs.map(([flag, value]) => `${flag} = ${value}`).join(", ")} WHERE id = '${grant}';`;
    }
    case "place_active": {
      const place = uuid(entry.placeId, "placeId");
      const tenant = inBlock(entry.tenantId, "tenantId");
      if (typeof entry.prior !== "boolean") throw new Error("REFUSING: place_active needs a boolean prior value.");
      return `UPDATE public.custody_locations SET active = ${entry.prior} WHERE id = '${place}' AND tenant_id = '${tenant}';`;
    }
    case "business_grant": {
      const grant = inBlock(entry.grantId, "grantId");
      const by = inBlock(entry.revokedBy, "revokedBy");
      return `UPDATE public.scope_grants SET revoked_at = now(), revoked_by_actor_id = '${by}' WHERE id = '${grant}' AND scope_kind = 'business_all' AND revoked_at IS NULL;`;
    }
    default:
      throw new Error("REFUSING: unknown live journal entry kind.");
  }
}

/** One transaction: the cluster check first, then each undo statement. */
export function undoTransaction(entries, systemIdentifier) {
  return ["BEGIN;", clusterGuardSql(systemIdentifier), ...entries.map(undoStatement), "COMMIT;"].join("\n");
}

/**
 * Suite side: record an entry before the change it undoes. Returns its id.
 * @param {string} home
 * @param {string} systemIdentifier the verified cluster the change is made on
 * @param {Record<string, any>} entry
 */
export function recordUndo(home, systemIdentifier, entry) {
  undoStatement(entry);
  clusterGuardSql(systemIdentifier);
  const dir = journalDirFor(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const staged = join(dir, `${id}.tmp`);
  writeFileSync(staged, `${JSON.stringify({ ...entry, systemIdentifier, recordedAt: new Date().toISOString() })}\n`, { mode: 0o600 });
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
 * Runner side, under the stack lock after the cluster check: replay the entries
 * recorded on this cluster in one guarded transaction, then remove them. Entries
 * from another cluster are left in place and counted, never applied.
 * @param {{ home: string, systemIdentifier: string, run: (sql: string) => string }} input
 */
export function replayJournal({ home, systemIdentifier, run }) {
  const all = readJournal(home);
  const mine = all.filter(({ entry }) => entry?.systemIdentifier === systemIdentifier);
  if (mine.length > 0) {
    run(undoTransaction(mine.map(({ entry }) => entry), systemIdentifier));
    const dir = journalDirFor(home);
    for (const { name } of mine) rmSync(join(dir, name), { force: true });
  }
  const kinds = {};
  for (const { entry } of mine) kinds[entry.kind] = (kinds[entry.kind] ?? 0) + 1;
  return { replayed: mine.length, kinds, otherCluster: all.length - mine.length };
}

// The undo journal for state a live suite switches on purpose and puts back itself.
//
// A suite records one entry BEFORE it changes a row: the fixture run the row belongs
// to, a sequence number, which row, the value it had (prior) and the value the change
// sets (changed), and the cluster it is on. It deletes the entry only after its own
// restore committed. A worker that is killed in between leaves the entry, and
// `pnpm verify:phase` replays it under the stack lock, inside one transaction that
// first checks the cluster.
//
// Replay is conditional, newest entry first (undo order), in one transaction; each
// entry's statement and its outcomes are in live-journal-plan.mjs: rows locked, exact
// values compared, every restoring UPDATE conditional on the changed value with its
// row count checked. Two pending entries on the same value refuse the replay before
// anything runs, naming both files. Entries of an older format are refused, naming
// the file. The replay returns how many entries it restored, found already restored,
// kept (a revocation, which is never undone) and found absent, read inside the
// transaction.
//
// The journal lives beside the lock directory, not in it: releasing the lock (or
// clearing a stale one by hand) removes that directory, which is exactly when an
// interrupted run's entries are needed.
//
// Entries are data, never SQL. Every kind and key is closed, every id the fixture
// makes must be a uuid of the fixture run (recomputed from the run id, or checked in
// SQL against the run's actors), every value is a boolean, a uuid or an exact
// timestamp, and the statements are built from those fields.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { OUTCOME_SQL, JOURNAL_VERSION, plan, undoStatement } from "./live-journal-plan.mjs";
import { clusterGuardSql } from "./live-verification.mjs";

export { FIXTURE_ACTORS, JOURNAL_VERSION, fixtureId, journalTimestamp, undoStatement } from "./live-journal-plan.mjs";

const ENTRY_FILE = /^[0-9a-f-]{36}\.json$/;
const OUTCOME = /^LIVE_JOURNAL_OUTCOME\|(\d+)\|(\d+)(?:\|(\d+))?$/m;

/** @param {string} home */
export function journalDirFor(home) {
  if (!home || !home.startsWith("/")) throw new Error("REFUSING: HOME must be an absolute path for the live journal.");
  return resolve(home, ".cache/terroir-rebuild", "live-journal");
}

/** One transaction: the cluster check first, then each undo statement in the given order. */
export function undoTransaction(entries, systemIdentifier) {
  return ["BEGIN;", clusterGuardSql(systemIdentifier), ...entries.map(undoStatement), OUTCOME_SQL, "COMMIT;"].join("\n");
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
 * Suite side: record an entry before the change it undoes. Returns its id. A second
 * entry on a value that already has one is refused, unless it is the same change
 * again, which returns the first entry's id (see sameValueEntry).
 * @param {string} home
 * @param {string} systemIdentifier the verified cluster the change is made on
 * @param {Record<string, any>} entry the kind's fields, prior, changed and runId
 */
export function recordUndo(home, systemIdentifier, entry) {
  const full = { ...entry, version: JOURNAL_VERSION, seq: nextSeq(), systemIdentifier, recordedAt: new Date().toISOString() };
  const step = plan(full);
  clusterGuardSql(systemIdentifier);
  const existing = sameValueEntry(home, full, step.values);
  if (existing) return existing;
  const dir = journalDirFor(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const staged = join(dir, `${id}.tmp`);
  writeFileSync(staged, `${JSON.stringify(full)}\n`, { mode: 0o600 });
  renameSync(staged, join(dir, `${id}.json`));
  return id;
}

/** An entry's fields without its stamps, in a stable key order, for comparing two entries. */
function canonical(entry) {
  const { seq: _seq, recordedAt: _recordedAt, ...rest } = entry;
  const sorted = (value) => (value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value);
  return JSON.stringify(sorted(rest));
}

/**
 * One entry per value on a cluster. A pending entry of this cluster that names any of
 * `values` refuses the new one, unless the new one is the same change again (same run,
 * row, prior value and changed value): then the existing entry's id is returned and no
 * second file is written. Entries that do not parse are left to the replay, which
 * refuses them by name.
 */
function sameValueEntry(home, full, values) {
  for (const { name, entry } of readJournal(home)) {
    if (entry?.systemIdentifier !== full.systemIdentifier) continue;
    let theirs;
    try {
      theirs = plan(entry).values;
    } catch {
      continue;
    }
    const shared = values.find((value) => theirs.includes(value));
    if (shared === undefined) continue;
    if (canonical(entry) === canonical(full)) return name.replace(/\.json$/, "");
    throw new Error(`REFUSING: live journal entry ${name} already records a change to ${shared} (run ${entry.runId}); restore it first, or see "A stuck journal entry" in docs/runbooks/local-stack.md.`);
  }
  return null;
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
  let restored = 0;
  let already = 0;
  let kept = 0;
  if (mine.length > 0) {
    const outcome = OUTCOME.exec(String(run(undoTransaction(mine.map(({ entry }) => entry), systemIdentifier)) ?? ""));
    // The counts are read inside the transaction; no line means it did not run to the end.
    if (!outcome) throw new Error(`REFUSING: the journal replay reported no outcome, so it is not known to have committed; inspect ${dir} by hand.`);
    [restored, already, kept] = [Number(outcome[1]), Number(outcome[2]), Number(outcome[3] ?? 0)];
    for (const { name } of mine) rmSync(join(dir, name), { force: true });
  }
  const kinds = {};
  for (const { entry } of mine) kinds[entry.kind] = (kinds[entry.kind] ?? 0) + 1;
  return {
    replayed: mine.length, restored, already, kept, absent: mine.length - restored - already - kept, kinds, otherCluster: all.length - mine.length,
  };
}

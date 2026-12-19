// @vitest-environment node
//
// Live proof of the undo journal's replay (scripts/local/live-journal.mjs) on the
// verified stack: the same transaction `pnpm verify:phase` replays, run through the
// owner session, on one fresh fixture run. Each real change is first journaled under
// this account's home, so a worker killed here is recovered by the next verified run.
// The probes replay from a scratch journal directory and show:
//  - a killed worker's change is restored from the stored entry (restored 1);
//  - an entry whose row is already back at its prior value is counted, not rewritten;
//  - a later change (another exact timestamp) is refused as a conflict and kept;
//  - an entry that names another run's actors is refused as foreign;
//  - a swap pair with one side gone is refused as partial.
// Runs only inside a verified run (pnpm verify:phase) with RUN_PILOT_FRESH_LIVE_TESTS=1.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { journalTimestamp } from "../../../scripts/local/live-journal-plan.mjs";
import { forgetUndo, journalDirFor, recordUndo, replayJournal } from "../../../scripts/local/live-journal.mjs";

import { createPilotFreshFixture, type PilotFreshFixture } from "./pilot-fresh";
import { freshId, liveRunRequested, loadFreshRuntimeEnv, ownerTargetFor } from "./pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, runOwnerTransaction, sqlLiteral } from "./pilot-fresh-sql";

const runLive = liveRunRequested();
const HOME = process.env.HOME ?? "";
/** A well-formed run id that no fixture run uses. */
const OTHER_RUN = "zz0000000000-0123456789ab";

let fixture: PilotFreshFixture;
const scratch: string[] = [];
/** Real changes journaled under HOME and not yet restored by a probe. */
const pending = new Set<string>();

const target = () => ownerTargetFor(loadFreshRuntimeEnv());
const query = (sql: string) => runOwnerQuery(target(), sql);
const owner = (sql: string) => runOwnerSql(target(), sql);

/** A scratch home whose journal holds exactly the given entry files. */
function scratchHome(): string {
  const home = mkdtempSync(join(tmpdir(), "live-journal-live-"));
  scratch.push(home);
  mkdirSync(journalDirFor(home), { recursive: true });
  return home;
}

/** Replays the scratch journal through the owner session, the way the runner does. */
function replay(home: string) {
  const { systemIdentifier } = target();
  return replayJournal({ home, systemIdentifier, run: (script: string) => runOwnerTransaction(target(), script) });
}

/** Records an entry in the real journal before the change, as a suite does. */
function journalReal(entry: Record<string, unknown>): string {
  const id = recordUndo(HOME, target().systemIdentifier, { ...entry, runId: fixture.runId });
  pending.add(id);
  return id;
}

/** Copies a stored real entry into a scratch journal: the file a killed worker leaves. */
function copyToScratch(id: string): string {
  const home = scratchHome();
  writeFileSync(join(journalDirFor(home), `${id}.json`), readFileSync(join(journalDirFor(HOME), `${id}.json`), "utf8"));
  return home;
}

/** Records a probe entry in a scratch journal only. */
function probe(entry: Record<string, unknown>): string {
  const home = scratchHome();
  recordUndo(home, target().systemIdentifier, entry);
  return home;
}

const venueGrant = () => {
  const [id] = query(`select id from public.scope_grants where actor_id = ${sqlLiteral(freshId(fixture.runId, "actor-a1"))}
    and scope_kind = 'venue' and venue_id = ${sqlLiteral(fixture.ids.venues.a1)} and revoked_at is null`);
  if (!id) throw new Error("no venue grant for a1");
  return id;
};
const canCount = (grantId: string) => query(`select can_count::text from public.scope_grants where id = ${sqlLiteral(grantId)}`)[0];
const disabledAt = (actorId: string) => query(`select coalesce(to_char(disabled_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'null')
  from public.actors where id = ${sqlLiteral(actorId)}`)[0];

describe.skipIf(!runLive).sequential("live undo journal replay (live)", () => {
  beforeAll(async () => {
    fixture = await createPilotFreshFixture();
  }, 60_000);

  afterAll(async () => {
    // A probe that failed half-way leaves its real change journaled: restore it now
    // through the same replay; anything still pending is left for the next verified run.
    const failures: string[] = [];
    for (const id of pending) {
      try {
        replay(copyToScratch(id));
        forgetUndo(HOME, id);
      } catch (error) {
        failures.push(`${id}: ${(error as Error).message}`);
      }
    }
    pending.clear();
    for (const home of scratch) rmSync(home, { recursive: true, force: true });
    // The fixture cleanup runs even when a restore failed; the kept entry is the record.
    if (fixture) expect((await fixture.cleanup()).kind).toBe("removed");
    expect(failures).toEqual([]);
  }, 60_000);

  test("restores a killed worker's change from the stored entry, then counts it as already restored", () => {
    const grantId = venueGrant();
    const prior = canCount(grantId) === "true";
    const id = journalReal({ kind: "grant_flags", grantId, prior: { can_count: prior }, changed: { can_count: !prior } });
    owner(`update public.scope_grants set can_count = ${!prior} where id = ${sqlLiteral(grantId)} and can_count = ${prior};`);
    expect(canCount(grantId)).toBe(String(!prior));
    // The worker "died" here: its own restore never ran. The stored entry restores it.
    expect(replay(copyToScratch(id))).toMatchObject({ replayed: 1, restored: 1, already: 0, absent: 0 });
    expect(canCount(grantId)).toBe(String(prior));
    // The same entry replayed again finds the prior value and changes nothing.
    expect(replay(copyToScratch(id))).toMatchObject({ replayed: 1, restored: 0, already: 1, absent: 0 });
    expect(canCount(grantId)).toBe(String(prior));
    forgetUndo(HOME, id);
    pending.delete(id);
  });

  test("refuses a later change as a conflict, keeps the entry, and leaves the row as it is", () => {
    const actorId = freshId(fixture.runId, "actor-a2");
    expect(disabledAt(actorId)).toBe("null");
    const actual = journalTimestamp();
    const id = journalReal({ kind: "actor_disabled", actorId, prior: null, changed: actual });
    owner(`update public.actors set disabled_at = ${sqlLiteral(actual)}::timestamptz where id = ${sqlLiteral(actorId)} and disabled_at is null;`);
    // An entry for an earlier change at another exact time: the row has moved on since.
    const earlier = journalTimestamp(new Date(Date.parse(actual) - 1000));
    const home = probe({ kind: "actor_disabled", actorId, prior: null, changed: earlier, runId: fixture.runId });
    expect(() => replay(home)).toThrow(/LIVE_JOURNAL_CONFLICT: actor .* is .*, neither the changed value nor the prior value/);
    expect(disabledAt(actorId)).toBe(actual);
    expect(readdirSync(journalDirFor(home))).toHaveLength(1);
    // The real entry, at the exact time of the real change, restores it.
    expect(replay(copyToScratch(id))).toMatchObject({ restored: 1 });
    expect(disabledAt(actorId)).toBe("null");
    forgetUndo(HOME, id);
    pending.delete(id);
  });

  test("refuses an entry that names another run's actors as foreign and changes nothing", () => {
    const grantId = venueGrant();
    const now = canCount(grantId) === "true";
    // Shaped so that, were it not refused, it would flip the flag.
    const home = probe({ kind: "grant_flags", grantId, prior: { can_count: !now }, changed: { can_count: now }, runId: OTHER_RUN });
    expect(() => replay(home)).toThrow(/LIVE_JOURNAL_FOREIGN: grant .* is not a row of fixture run zz0000000000-0123456789ab/);
    expect(canCount(grantId)).toBe(String(now));
  });

  test("refuses a swap pair with one side gone as partial and changes nothing", () => {
    const from = freshId(fixture.runId, "actor-a1");
    const to = freshId(fixture.runId, "actor-a2");
    const accounts = () => query(`select id || '=' || coalesce(auth_user_id::text, 'null') from public.actors
      where id in (${sqlLiteral(from)}, ${sqlLiteral(to)}) order by id`);
    const before = accounts();
    const gone = randomUUID();
    const home = probe({
      kind: "actor_swap", from, to, runId: fixture.runId,
      prior: { from: fixture.actors.a1.id, to: gone }, changed: { from: null, to: fixture.actors.a1.id },
    });
    expect(() => replay(home)).toThrow(/LIVE_JOURNAL_PARTIAL: only part of actors .* remains; nothing was restored/);
    expect(accounts()).toEqual(before);
  });
});

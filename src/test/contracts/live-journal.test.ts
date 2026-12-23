// The undo journal, with no database: which entries are accepted, the conditional
// statement each one replays, and that a replay touches only the recorded rows on the
// verified cluster, newest first, refusing two entries on one value. The statements
// themselves run against Postgres in src/test/fixtures/live-journal-live.test.ts
// (conflict, already restored, foreign run, partial swap and a killed worker).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lockDirFor } from "../../../scripts/db/lock.mjs";
import {
  FIXTURE_ACTORS, fixtureId, forgetUndo, journalDirFor, journalTimestamp, readJournal, recordUndo, replayJournal,
  undoStatement, undoTransaction,
} from "../../../scripts/local/live-journal.mjs";
import { NAMES, freshId } from "../fixtures/pilot-fresh-env";

const CLUSTER = "7400000000000000001";
const OTHER = "7400000000000000002";
const RUN = "mxzz0001-0123456789ab";
const GRANT = fixtureId(RUN, "grant-a1");
// The database makes place ids, so a place is outside the block; its business is the run's.
const PLACE = "3c0ffee0-aaaa-4bbb-8ccc-dddddddddddd";
const BUSINESS = fixtureId(RUN, "business-b");
const ACTOR = fixtureId(RUN, "actor-a2");
const OTHER_ACTOR = fixtureId(RUN, "actor-noGrant");
const USER_A2 = "00000000-0000-4000-8000-0000000000a2";
const USER_NO_GRANT = "00000000-0000-4000-8000-0000000000f0";
const AT = "2026-12-19T07:00:00.123456Z";

const flags = (prior: Record<string, boolean>, changed?: Record<string, boolean>) => ({
  kind: "grant_flags", runId: RUN, grantId: GRANT, prior,
  changed: changed ?? Object.fromEntries(Object.keys(prior).map((flag) => [flag, true])),
});
const place = (overrides: Record<string, unknown> = {}) => ({
  kind: "place_active", runId: RUN, placeId: PLACE, tenantId: BUSINESS, prior: true, changed: false, ...overrides,
});
const swap = () => ({
  kind: "actor_swap", runId: RUN, from: OTHER_ACTOR, to: ACTOR,
  prior: { from: USER_NO_GRANT, to: USER_A2 }, changed: { from: null, to: USER_NO_GRANT },
});
/** What recordUndo stores: the entry plus version, sequence, cluster and time. */
const stored = (entry: Record<string, unknown>, seq = "1") =>
  ({ ...entry, version: 3, seq, systemIdentifier: CLUSTER, recordedAt: "2026-12-19T00:00:00.000Z" });

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "live-journal-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function writeEntry(name: string, entry: unknown) {
  mkdirSync(journalDirFor(home), { recursive: true });
  writeFileSync(join(journalDirFor(home), name), JSON.stringify(entry));
}

describe("fixture ids", () => {
  it("are the fixture's own ids, recomputed from the run id", () => {
    expect(FIXTURE_ACTORS).toEqual([...NAMES]);
    for (const label of ["actor-a1", "business-a", "business-b", "business-grant-x"]) {
      expect(fixtureId(RUN, label)).toBe(freshId(RUN, label));
    }
  });
});

describe("undoStatement", () => {
  it("locks the rows, then restores the flags only with an UPDATE conditional on the changed value whose row count is checked", () => {
    const sql = undoStatement(stored(flags({ can_service: false, can_count: true })));
    expect(sql).toMatch(/^DO \$undo\$/);
    expect(sql).toContain(`present := (SELECT count(*) FROM (SELECT 1 FROM public.scope_grants WHERE id IN ('${GRANT}') FOR UPDATE) AS locked);`);
    expect(sql).toContain("LIVE_JOURNAL_FOREIGN");
    expect(sql).toContain(`UPDATE public.scope_grants SET can_count = true, can_service = false
      WHERE id = '${GRANT}' AND can_count = true AND can_service = true;
    GET DIAGNOSTICS touched = ROW_COUNT;
    IF touched <> 1 THEN`);
    expect(sql).toContain("ELSIF current_value = 'true|false' THEN");
    expect(undoStatement(stored(flags({ can_place_sealed: true, can_manage_places: false })))).toContain("SET can_manage_places = false, can_place_sealed = true");
    expect(() => undoStatement(stored(flags({ can_receive: false })))).toThrow();
  });

  it("puts a place back only within its fixture business and only while it is still inactive", () => {
    const sql = undoStatement(stored(place()));
    expect(sql).toContain(`UPDATE public.custody_locations SET active = true
      WHERE id = '${PLACE}' AND tenant_id = '${BUSINESS}' AND active = false;`);
  });

  it("revokes an inserted business grant at its exact recorded time, only while it is still active", () => {
    const sql = undoStatement(stored({
      kind: "business_grant", runId: RUN, grantId: fixtureId(RUN, "business-grant-1"), revokedBy: ACTOR, prior: AT, changed: null,
    }));
    expect(sql).toContain(`SET revoked_at = '${AT}'::timestamptz, revoked_by_actor_id = '${ACTOR}'`);
    expect(sql).toContain("AND revoked_at IS NULL AND revoked_by_actor_id IS NULL;");
    expect(sql).toContain(`ELSIF current_value = '${AT}|${ACTOR}' THEN`);
  });

  it("journals a revocation exactly; it is never undone (0152 makes revocation immutable) and counts as kept, not restored", () => {
    const entry = stored({ kind: "grant_revoked", runId: RUN, grantId: GRANT, revokedBy: ACTOR, prior: null, changed: AT });
    const sql = undoStatement(entry);
    expect(sql).not.toMatch(/UPDATE public\.scope_grants/);
    expect(sql).toContain(`IF current_value = '${AT}|${ACTOR}' THEN`);
    expect(sql).toContain("terroir.journal_kept");
    expect(sql).not.toContain("terroir.journal_restored");
    expect(sql).toContain("ELSIF current_value = 'null|null' THEN");
    expect(sql).toContain(`WHERE id = '${GRANT}' AND actor_id IN (`);
    for (const bad of [
      { ...entry, prior: AT },
      { ...entry, changed: null },
      { ...entry, changed: "2026-12-19T07:00:00.123Z" },
      { ...entry, revokedBy: fixtureId("other0001-0123456789ab", "actor-a2") },
      { ...entry, grantId: "00000000-1111-4222-8333-444444444444" },
    ]) {
      expect(() => undoStatement(bad), JSON.stringify(bad)).toThrow(/REFUSING/);
    }
  });

  it("undoes an account swap with two conditional updates and refuses a pair with one account gone", () => {
    const sql = undoStatement(stored(swap()));
    expect(sql).toContain(`UPDATE public.actors SET auth_user_id = '${USER_A2}' WHERE id = '${ACTOR}' AND auth_user_id = '${USER_NO_GRANT}';`);
    expect(sql).toContain(`UPDATE public.actors SET auth_user_id = '${USER_NO_GRANT}' WHERE id = '${OTHER_ACTOR}' AND auth_user_id IS NULL;`);
    expect(sql).toContain(`IF present <> 2 OR NOT ((SELECT count(*) FROM auth.users WHERE id IN ('${USER_NO_GRANT}', '${USER_A2}')) = 2) THEN
    RAISE EXCEPTION 'LIVE_JOURNAL_PARTIAL`);
  });

  it("clears a disabled_at or archived_at only while it holds the exact recorded timestamp", () => {
    expect(undoStatement(stored({ kind: "actor_disabled", runId: RUN, actorId: ACTOR, prior: null, changed: AT })))
      .toContain(`UPDATE public.actors SET disabled_at = NULL WHERE id = '${ACTOR}' AND disabled_at = '${AT}'::timestamptz;`);
    expect(undoStatement(stored({ kind: "tenant_archived", runId: RUN, tenantId: BUSINESS, prior: null, changed: AT })))
      .toContain(`UPDATE public.tenants SET archived_at = NULL WHERE id = '${BUSINESS}' AND archived_at = '${AT}'::timestamptz;`);
  });

  it("writes timestamps in the exact form the database prints", () => {
    expect(journalTimestamp(new Date("2026-12-19T07:00:00.123Z"))).toBe("2026-12-19T07:00:00.123000Z");
  });

  it("refuses old-format entries, ids of another run or outside the block, extra keys and inexact values", () => {
    const strange = fixtureId("other0001-0123456789ab", "actor-a2");
    const bad = [
      { kind: "grant_flags", grantId: GRANT, prior: { can_service: false } },
      { ...stored(flags({ can_service: false })), version: 2 },
      { ...stored(flags({ can_service: false })), seq: "x" },
      { ...stored(flags({ can_service: false })), runId: "Run-1" },
      stored({ ...flags({ can_service: false }), grantId: "00000000-1111-4222-8333-444444444444" }),
      stored({ ...flags({ can_service: false }), grantId: `${GRANT}' or true --` }),
      stored(flags({ can_receive: false })),
      stored(flags({ can_service: false }, { can_count: true })),
      stored({ ...flags({ can_service: false }), changed: { can_service: "true" } }),
      stored(flags({})),
      stored({ ...flags({ can_service: false }), sql: "drop table x" }),
      stored(place({ prior: "true" })),
      stored(place({ tenantId: fixtureId(RUN, "business-c") })),
      stored(place({ placeId: PLACE.toUpperCase() })),
      stored({ kind: "business_grant", runId: RUN, grantId: GRANT, revokedBy: strange, prior: AT, changed: null }),
      stored({ kind: "business_grant", runId: RUN, grantId: GRANT, revokedBy: ACTOR, prior: "revoked", changed: "active" }),
      stored({ kind: "business_grant", runId: RUN, grantId: GRANT, revokedBy: ACTOR, prior: "2026-12-19T07:00:00.123Z", changed: null }),
      stored({ ...swap(), to: strange }),
      stored({ ...swap(), changed: { from: null, to: USER_A2 } }),
      stored({ kind: "actor_disabled", runId: RUN, actorId: strange, prior: null, changed: AT }),
      stored({ kind: "actor_disabled", runId: RUN, actorId: ACTOR, prior: "enabled", changed: "disabled" }),
      stored({ kind: "actor_disabled", runId: RUN, actorId: ACTOR, prior: null, changed: `${AT}' or true --` }),
      stored({ kind: "tenant_archived", runId: RUN, tenantId: fixtureId(RUN, "business-x"), prior: null, changed: AT }),
      stored({ kind: "delete_everything", runId: RUN }),
      null,
    ];
    for (const entry of bad) expect(() => undoStatement(entry as never), JSON.stringify(entry)).toThrow(/REFUSING/);
  });

  it("wraps every undo in one transaction that checks the cluster first and reads the outcome before it commits", () => {
    const sql = undoTransaction([stored(place())], CLUSTER);
    const lines = sql.split("\n");
    expect(lines[0]).toBe("BEGIN;");
    expect(sql.indexOf("CLUSTER_MISMATCH")).toBeLessThan(sql.indexOf("UPDATE public.custody_locations"));
    expect(sql.indexOf("UPDATE public.custody_locations")).toBeLessThan(sql.indexOf("LIVE_JOURNAL_OUTCOME"));
    expect(lines.at(-1)).toBe("COMMIT;");
  });
});

describe("the journal files", () => {
  it("lives beside the lock directory, so releasing or clearing the lock keeps it", () => {
    expect(journalDirFor(home).startsWith(lockDirFor(home))).toBe(false);
    recordUndo(home, CLUSTER, place());
    mkdirSync(lockDirFor(home), { recursive: true });
    rmSync(lockDirFor(home), { recursive: true, force: true });
    expect(readJournal(home)).toHaveLength(1);
  });

  it("records the run, a sequence number, the cluster and the changed value, and forgets it after the restore", () => {
    const id = recordUndo(home, CLUSTER, flags({ can_count: false }));
    const [{ entry }] = readJournal(home);
    expect(entry).toEqual(expect.objectContaining({
      version: 3, runId: RUN, kind: "grant_flags", grantId: GRANT, systemIdentifier: CLUSTER,
      prior: { can_count: false }, changed: { can_count: true },
    }));
    expect(entry.seq).toMatch(/^[0-9]+$/);
    forgetUndo(home, id);
    expect(readJournal(home)).toEqual([]);
  });

  it("gives later entries larger sequence numbers", () => {
    recordUndo(home, CLUSTER, place());
    recordUndo(home, CLUSTER, flags({ can_count: false }));
    const entries = readJournal(home).map(({ entry }) => entry);
    const seqOf = (kind: string) => BigInt(entries.find((entry) => entry.kind === kind)?.seq ?? "0");
    expect(seqOf("grant_flags")).toBeGreaterThan(seqOf("place_active"));
  });

  it("refuses to record an entry it could not undo, or without a numeric cluster id", () => {
    expect(() => recordUndo(home, CLUSTER, place({ placeId: "x" }))).toThrow(/REFUSING/);
    expect(() => recordUndo(home, "", place())).toThrow(/REFUSING/);
    expect(existsSync(journalDirFor(home))).toBe(false);
  });

  it("refuses an unreadable entry rather than skipping it", () => {
    mkdirSync(journalDirFor(home), { recursive: true });
    writeFileSync(join(journalDirFor(home), "00000000-0000-4000-8000-000000000000.json"), "{");
    expect(() => readJournal(home)).toThrow(/unreadable/);
  });
});

describe("one entry per value", () => {
  const files = () => readdirSync(journalDirFor(home)).filter((name) => name.endsWith(".json"));

  it("refuses a second entry on the same row and column in one run, keeping only the first", () => {
    recordUndo(home, CLUSTER, flags({ can_count: false }));
    expect(() => recordUndo(home, CLUSTER, flags({ can_count: true }, { can_count: false })))
      .toThrow(/REFUSING: live journal entry [0-9a-f-]{36}\.json already records a change to scope_grants\.can_count:/);
    // Overlapping on one of two flags is the same value.
    expect(() => recordUndo(home, CLUSTER, flags({ can_service: false, can_count: true }, { can_service: true, can_count: false })))
      .toThrow(/already records a change to scope_grants\.can_count:/);
    expect(() => recordUndo(home, CLUSTER, place({ prior: false, changed: true }))).not.toThrow();
    expect(() => recordUndo(home, CLUSTER, place())).toThrow(/already records a change to custody_locations\.active:/);
    expect(files()).toHaveLength(2);
  });

  it("accepts the same change again (same prior value) as the existing entry, without a second file", () => {
    const first = recordUndo(home, CLUSTER, flags({ can_count: false }));
    expect(recordUndo(home, CLUSTER, flags({ can_count: false }))).toBe(first);
    expect(files()).toEqual([`${first}.json`]);
    // The same prior but another changed value cannot share one entry: refused.
    expect(() => recordUndo(home, CLUSTER, flags({ can_count: false }, { can_count: false })))
      .toThrow(/already records a change to scope_grants\.can_count:/);
  });

  it("refuses an entry of another run on the same value, and leaves other clusters alone", () => {
    recordUndo(home, CLUSTER, flags({ can_count: false }));
    const other = "mxzz0002-0123456789ab";
    const foreign = { ...flags({ can_count: false }), runId: other, grantId: GRANT };
    expect(() => recordUndo(home, CLUSTER, foreign)).toThrow(/already records a change/);
    expect(() => recordUndo(home, OTHER, flags({ can_count: false }))).not.toThrow();
    expect(files()).toHaveLength(2);
  });
});

describe("replayJournal", () => {
  const OUTCOME = (restored: number, already: number) => `LIVE_JOURNAL_OUTCOME|${restored}|${already}\n`;
  const replay = (answer = OUTCOME(0, 0)) => {
    const ran: string[] = [];
    const result = replayJournal({ home, systemIdentifier: CLUSTER, run: (sql: string) => { ran.push(sql); return answer; } });
    return { ran, result };
  };

  it("replays only this cluster's entries, newest first, in one guarded transaction, reports the counts read inside it, then removes them", () => {
    recordUndo(home, CLUSTER, flags({ can_service: false }));
    recordUndo(home, CLUSTER, swap());
    recordUndo(home, OTHER, place());
    const { ran, result } = replay(OUTCOME(1, 1));
    expect(result).toEqual({ replayed: 2, restored: 1, already: 1, kept: 0, absent: 0, kinds: { actor_swap: 1, grant_flags: 1 }, otherCluster: 1 });
    expect(ran).toHaveLength(1);
    expect(ran[0]).toContain(`<> '${CLUSTER}' THEN`);
    expect(ran[0].indexOf("public.actors")).toBeLessThan(ran[0].indexOf("public.scope_grants"));
    expect(ran[0]).not.toContain(PLACE);
    expect(readJournal(home).map(({ entry }) => entry.systemIdentifier)).toEqual([OTHER]);
  });

  it("reports a revocation a killed worker left as kept, separately from restored and absent", () => {
    recordUndo(home, CLUSTER, { kind: "grant_revoked", runId: RUN, grantId: GRANT, revokedBy: ACTOR, prior: null, changed: AT });
    recordUndo(home, CLUSTER, place());
    const { result } = replay("LIVE_JOURNAL_OUTCOME|1|0|1\n");
    expect(result).toMatchObject({ replayed: 2, restored: 1, already: 0, kept: 1, absent: 0, kinds: { grant_revoked: 1, place_active: 1 } });
    expect(readJournal(home)).toEqual([]);
  });

  it("restores what a killed worker left: its entry outlives the worker and the next replay undoes it", () => {
    // A worker records its entry, makes its change and is killed before its own restore.
    const workerHome = home;
    recordUndo(workerHome, CLUSTER, place());
    // ...no forgetUndo: the worker never got there.
    const { ran, result } = replay(OUTCOME(1, 0));
    expect(ran).toHaveLength(1);
    expect(ran[0]).toContain(`WHERE id = '${PLACE}' AND tenant_id = '${BUSINESS}' AND active = false;`);
    expect(result).toMatchObject({ replayed: 1, restored: 1, already: 0, absent: 0 });
    expect(readJournal(home)).toEqual([]);
  });

  it("keeps every entry and refuses when the replay printed no outcome (it did not reach its commit)", () => {
    recordUndo(home, CLUSTER, place());
    expect(() => replay("")).toThrow(/REFUSING: the journal replay reported no outcome/);
    expect(readJournal(home)).toHaveLength(1);
  });

  it("refuses two entries on one value before running anything, naming both files", () => {
    writeEntry("11111111-1111-4111-8111-111111111111.json", stored(flags({ can_service: false }), "1"));
    writeEntry("22222222-2222-4222-8222-222222222222.json", stored(flags({ can_service: true, can_count: false }), "2"));
    const ran: string[] = [];
    expect(() => replayJournal({ home, systemIdentifier: CLUSTER, run: (sql: string) => { ran.push(sql); return OUTCOME(0, 0); } }))
      .toThrow(/11111111-1111-4111-8111-111111111111\.json and 22222222-2222-4222-8222-222222222222\.json both change scope_grants\.can_service/);
    expect(ran).toEqual([]);
    expect(readJournal(home)).toHaveLength(2);
  });

  it("refuses an old-format entry by name, before running anything", () => {
    writeEntry("33333333-3333-4333-8333-333333333333.json", { ...stored(place()), version: 2 });
    const ran: string[] = [];
    expect(() => replayJournal({ home, systemIdentifier: CLUSTER, run: (sql: string) => { ran.push(sql); return OUTCOME(0, 0); } }))
      .toThrow(/old-format entry.*33333333-3333-4333-8333-333333333333\.json/);
    expect(ran).toEqual([]);
    expect(readdirSync(journalDirFor(home))).toHaveLength(1);
  });

  it("keeps every entry when the replay fails", () => {
    recordUndo(home, CLUSTER, place());
    expect(() => replayJournal({ home, systemIdentifier: CLUSTER, run: () => { throw new Error("LIVE_JOURNAL_CONFLICT"); } }))
      .toThrow(/LIVE_JOURNAL_CONFLICT/);
    expect(readJournal(home)).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(journalDirFor(home), readdirSync(journalDirFor(home))[0]), "utf8")).runId).toBe(RUN);
  });

  it("runs nothing for an empty journal", () => {
    const { ran, result } = replay();
    expect(result).toEqual({ replayed: 0, restored: 0, already: 0, kept: 0, absent: 0, kinds: {}, otherCluster: 0 });
    expect(ran).toEqual([]);
  });
});

describe("the agent live helper's writes", () => {
  const helper = readFileSync(join(process.cwd(), "src/adapters/agents/context/live.test-helper.ts"), "utf8");

  it("sends every owner write through journaled(), the revocation included", () => {
    const body = (name: string) => {
      const start = helper.indexOf(`function ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      const end = helper.indexOf("\n}\n", start);
      return helper.slice(start, end);
    };
    // ownerSql is called only by journaled(): its restore and its change, nowhere else.
    const outside = helper.replace(body("journaled"), "").replace(/export function ownerSql\(/, "");
    expect(outside.match(/ownerSql\(/g) ?? []).toEqual([]);
    expect(body("revokeGrant")).toMatch(/journaled\(\s*fixture,\s*\{ kind: "grant_revoked", grantId, revokedBy, prior: null, changed: at \}/);
    expect(body("revokeGrant")).not.toMatch(/now\(\)/);
  });
});

// The undo journal, with no database: which entries are accepted, the conditional
// statement each one replays, and that a replay touches only the recorded rows on the
// verified cluster, newest first, refusing two entries on one value.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lockDirFor } from "../../../scripts/db/lock.mjs";
import {
  FIXTURE_ACTORS, fixtureId, forgetUndo, journalDirFor, readJournal, recordUndo, replayJournal, undoStatement,
  undoTransaction,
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
  ({ ...entry, version: 2, seq, systemIdentifier: CLUSTER, recordedAt: "2026-12-19T00:00:00.000Z" });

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
  it("restores the flags only from the changed value, leaves the prior value, and refuses anything else", () => {
    const sql = undoStatement(stored(flags({ can_service: false, can_count: true })));
    expect(sql).toMatch(/^DO \$undo\$/);
    expect(sql).toContain(`IF NOT (EXISTS (SELECT 1 FROM public.scope_grants WHERE id = '${GRANT}')) THEN\n    RETURN;`);
    expect(sql).toContain(`actor_id IN ('${fixtureId(RUN, "actor-a1")}'`);
    expect(sql).toContain("LIVE_JOURNAL_FOREIGN");
    expect(sql).toContain(`concat_ws('|', can_count::text, can_service::text)`);
    expect(sql).toContain(`IF current_value = 'true|true' THEN
    UPDATE public.scope_grants SET can_count = true, can_service = false WHERE id = '${GRANT}';
  ELSIF current_value IS DISTINCT FROM 'true|false' THEN
    RAISE EXCEPTION 'LIVE_JOURNAL_CONFLICT`);
  });

  it("puts a place back only within its fixture business", () => {
    const sql = undoStatement(stored(place()));
    expect(sql).toContain(`tenant_id = '${BUSINESS}'))`);
    expect(sql).toContain(`IF current_value = 'false' THEN
    UPDATE public.custody_locations SET active = true WHERE id = '${PLACE}' AND tenant_id = '${BUSINESS}';
  ELSIF current_value IS DISTINCT FROM 'true' THEN`);
  });

  it("revokes an inserted business-wide grant of a run actor only while it is still active", () => {
    const sql = undoStatement(stored({
      kind: "business_grant", runId: RUN, grantId: fixtureId(RUN, "business-grant-1"), revokedBy: ACTOR,
      prior: "revoked", changed: "active",
    }));
    expect(sql).toContain("scope_kind = 'business_all' AND actor_id IN (");
    expect(sql).toContain(`revoked_by_actor_id = '${ACTOR}'`);
    expect(sql).toContain("AND revoked_at IS NULL;");
  });

  it("undoes an account swap as null, set, set in one statement, only for the run's Auth users", () => {
    const sql = undoStatement(stored(swap()));
    expect(sql).toContain(`email LIKE 'pilot-fresh-${RUN}-%@example.test') = 2`);
    expect(sql).toContain(`IF current_value = 'null|${USER_NO_GRANT}' THEN
    UPDATE public.actors SET auth_user_id = NULL WHERE id = '${OTHER_ACTOR}';
    UPDATE public.actors SET auth_user_id = '${USER_A2}' WHERE id = '${ACTOR}';
    UPDATE public.actors SET auth_user_id = '${USER_NO_GRANT}' WHERE id = '${OTHER_ACTOR}';
  ELSIF current_value IS DISTINCT FROM '${USER_NO_GRANT}|${USER_A2}' THEN`);
  });

  it("re-enables a disabled run actor and unarchives a run business", () => {
    expect(undoStatement(stored({ kind: "actor_disabled", runId: RUN, actorId: ACTOR, prior: "enabled", changed: "disabled" })))
      .toContain(`UPDATE public.actors SET disabled_at = NULL WHERE id = '${ACTOR}';`);
    expect(undoStatement(stored({ kind: "tenant_archived", runId: RUN, tenantId: BUSINESS, prior: "active", changed: "archived" })))
      .toContain(`UPDATE public.tenants SET archived_at = NULL WHERE id = '${BUSINESS}';`);
  });

  it("refuses old-format entries, ids of another run or outside the block, extra keys and bad values", () => {
    const strange = fixtureId("other0001-0123456789ab", "actor-a2");
    const bad = [
      { kind: "grant_flags", grantId: GRANT, prior: { can_service: false } },
      { ...stored(flags({ can_service: false })), version: 1 },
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
      stored({ kind: "business_grant", runId: RUN, grantId: GRANT, revokedBy: strange, prior: "revoked", changed: "active" }),
      stored({ ...swap(), to: strange }),
      stored({ ...swap(), changed: { from: null, to: USER_A2 } }),
      stored({ kind: "actor_disabled", runId: RUN, actorId: strange, prior: "enabled", changed: "disabled" }),
      stored({ kind: "tenant_archived", runId: RUN, tenantId: fixtureId(RUN, "business-x"), prior: "active", changed: "archived" }),
      stored({ kind: "delete_everything", runId: RUN }),
      null,
    ];
    for (const entry of bad) expect(() => undoStatement(entry as never), JSON.stringify(entry)).toThrow(/REFUSING/);
  });

  it("wraps every undo in one transaction that checks the cluster first", () => {
    const sql = undoTransaction([stored(place())], CLUSTER);
    const lines = sql.split("\n");
    expect(lines[0]).toBe("BEGIN;");
    expect(sql.indexOf("CLUSTER_MISMATCH")).toBeLessThan(sql.indexOf("UPDATE public.custody_locations"));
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
      version: 2, runId: RUN, kind: "grant_flags", grantId: GRANT, systemIdentifier: CLUSTER,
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

describe("replayJournal", () => {
  const replay = () => {
    const ran: string[] = [];
    const result = replayJournal({ home, systemIdentifier: CLUSTER, run: (sql: string) => { ran.push(sql); return ""; } });
    return { ran, result };
  };

  it("replays only this cluster's entries, newest first, in one guarded transaction, then removes them", () => {
    recordUndo(home, CLUSTER, flags({ can_service: false }));
    recordUndo(home, CLUSTER, swap());
    recordUndo(home, OTHER, place());
    const { ran, result } = replay();
    expect(result).toEqual({ replayed: 2, kinds: { actor_swap: 1, grant_flags: 1 }, otherCluster: 1 });
    expect(ran).toHaveLength(1);
    expect(ran[0]).toContain(`<> '${CLUSTER}' THEN`);
    expect(ran[0].indexOf("public.actors")).toBeLessThan(ran[0].indexOf("public.scope_grants"));
    expect(ran[0]).not.toContain(PLACE);
    expect(readJournal(home).map(({ entry }) => entry.systemIdentifier)).toEqual([OTHER]);
  });

  it("replays a stale entry on the same cluster as a conditional statement, never a blind write", () => {
    // A stale entry: an earlier run on this cluster, whose row may since have been put back or changed.
    writeEntry("11111111-1111-4111-8111-111111111111.json", stored(place(), "5"));
    const { ran } = replay();
    expect(ran[0]).toContain("IF current_value = 'false' THEN");
    expect(ran[0]).toContain("ELSIF current_value IS DISTINCT FROM 'true' THEN\n    RAISE EXCEPTION 'LIVE_JOURNAL_CONFLICT");
    expect(ran[0]).toContain("IF NOT (EXISTS (SELECT 1 FROM public.custody_locations WHERE id = ");
  });

  it("refuses two entries on one value before running anything, naming both files", () => {
    writeEntry("11111111-1111-4111-8111-111111111111.json", stored(flags({ can_service: false }), "1"));
    writeEntry("22222222-2222-4222-8222-222222222222.json", stored(flags({ can_service: true, can_count: false }), "2"));
    const ran: string[] = [];
    expect(() => replayJournal({ home, systemIdentifier: CLUSTER, run: (sql: string) => { ran.push(sql); return ""; } }))
      .toThrow(/11111111-1111-4111-8111-111111111111\.json and 22222222-2222-4222-8222-222222222222\.json both change scope_grants\.can_service/);
    expect(ran).toEqual([]);
    expect(readJournal(home)).toHaveLength(2);
  });

  it("refuses an old-format entry by name, before running anything", () => {
    writeEntry("33333333-3333-4333-8333-333333333333.json", { kind: "grant_flags", grantId: GRANT, prior: { can_service: false }, systemIdentifier: CLUSTER });
    const ran: string[] = [];
    expect(() => replayJournal({ home, systemIdentifier: CLUSTER, run: (sql: string) => { ran.push(sql); return ""; } }))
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
    expect(result).toEqual({ replayed: 0, kinds: {}, otherCluster: 0 });
    expect(ran).toEqual([]);
  });
});

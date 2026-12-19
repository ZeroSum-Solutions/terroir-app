// The undo journal, with no database: which entries are accepted, what each one
// undoes, and that a replay touches only the recorded rows on the verified cluster.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lockDirFor } from "../../../scripts/db/lock.mjs";
import {
  forgetUndo, journalDirFor, readJournal, recordUndo, replayJournal, undoStatement, undoTransaction,
} from "../../../scripts/local/live-journal.mjs";

const CLUSTER = "7400000000000000001";
const OTHER = "7400000000000000002";
const GRANT = "f153a000-1111-4222-8333-444444444444";
// The database makes place ids, so a place is outside the block; its business is inside.
const PLACE = "3c0ffee0-aaaa-4bbb-8ccc-dddddddddddd";
const BUSINESS = "f153a000-aaaa-4bbb-8ccc-000000000001";
const ACTOR = "f153a000-0000-4000-8000-000000000009";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "live-journal-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe("undoStatement", () => {
  it("puts back exactly the recorded flags on exactly the recorded grant", () => {
    expect(undoStatement({ kind: "grant_flags", grantId: GRANT, prior: { can_service: false, can_count: true } }))
      .toBe(`UPDATE public.scope_grants SET can_service = false, can_count = true WHERE id = '${GRANT}';`);
  });

  it("puts a place back to its recorded state, only within its fixture business", () => {
    expect(undoStatement({ kind: "place_active", placeId: PLACE, tenantId: BUSINESS, prior: true }))
      .toBe(`UPDATE public.custody_locations SET active = true WHERE id = '${PLACE}' AND tenant_id = '${BUSINESS}';`);
  });

  it("revokes an inserted business-wide grant explicitly, and only while it is still active", () => {
    expect(undoStatement({ kind: "business_grant", grantId: GRANT, revokedBy: ACTOR })).toBe(
      `UPDATE public.scope_grants SET revoked_at = now(), revoked_by_actor_id = '${ACTOR}' WHERE id = '${GRANT}' AND scope_kind = 'business_all' AND revoked_at IS NULL;`,
    );
  });

  it("refuses ids outside the fixture block, unknown kinds, flags and non-boolean values", () => {
    const bad = [
      { kind: "grant_flags", grantId: "00000000-1111-4222-8333-444444444444", prior: { can_service: false } },
      { kind: "grant_flags", grantId: `${GRANT}' or true --`, prior: { can_service: false } },
      { kind: "grant_flags", grantId: GRANT, prior: { can_receive: false } },
      { kind: "grant_flags", grantId: GRANT, prior: { can_service: "false" } },
      { kind: "grant_flags", grantId: GRANT, prior: {} },
      { kind: "place_active", placeId: PLACE, tenantId: BUSINESS, prior: "true" },
      { kind: "place_active", placeId: PLACE, prior: true },
      { kind: "place_active", placeId: PLACE, tenantId: "00000000-aaaa-4bbb-8ccc-000000000001", prior: true },
      { kind: "place_active", placeId: `${PLACE}' or true --`, tenantId: BUSINESS, prior: true },
      { kind: "place_active", placeId: PLACE.toUpperCase(), tenantId: BUSINESS, prior: true },
      { kind: "business_grant", grantId: GRANT, revokedBy: "someone" },
      { kind: "delete_everything" },
      null,
    ];
    for (const entry of bad) expect(() => undoStatement(entry as never), JSON.stringify(entry)).toThrow(/REFUSING/);
  });

  it("wraps every undo in one transaction that checks the cluster first", () => {
    const sql = undoTransaction([{ kind: "place_active", placeId: PLACE, tenantId: BUSINESS, prior: true }], CLUSTER);
    const lines = sql.split("\n");
    expect(lines[0]).toBe("BEGIN;");
    expect(sql.indexOf("CLUSTER_MISMATCH")).toBeLessThan(sql.indexOf("UPDATE public.custody_locations"));
    expect(lines.at(-1)).toBe("COMMIT;");
  });
});

describe("the journal files", () => {
  it("lives beside the lock directory, so releasing or clearing the lock keeps it", () => {
    expect(journalDirFor(home).startsWith(lockDirFor(home))).toBe(false);
    recordUndo(home, CLUSTER, { kind: "place_active", placeId: PLACE, tenantId: BUSINESS, prior: true });
    mkdirSync(lockDirFor(home), { recursive: true });
    rmSync(lockDirFor(home), { recursive: true, force: true });
    expect(readJournal(home)).toHaveLength(1);
  });

  it("records the entry with its cluster before the change and forgets it after the restore", () => {
    const id = recordUndo(home, CLUSTER, { kind: "grant_flags", grantId: GRANT, prior: { can_count: false } });
    expect(readJournal(home).map(({ entry }) => entry)).toEqual([
      expect.objectContaining({ kind: "grant_flags", grantId: GRANT, systemIdentifier: CLUSTER }),
    ]);
    forgetUndo(home, id);
    expect(readJournal(home)).toEqual([]);
  });

  it("refuses to record an entry it could not undo, or without a numeric cluster id", () => {
    expect(() => recordUndo(home, CLUSTER, { kind: "place_active", placeId: "x", tenantId: BUSINESS, prior: true })).toThrow(/REFUSING/);
    expect(() => recordUndo(home, "", { kind: "place_active", placeId: PLACE, tenantId: BUSINESS, prior: true })).toThrow(/REFUSING/);
    expect(existsSync(journalDirFor(home))).toBe(false);
  });

  it("refuses an unreadable entry rather than skipping it", () => {
    mkdirSync(journalDirFor(home), { recursive: true });
    writeFileSync(join(journalDirFor(home), "00000000-0000-4000-8000-000000000000.json"), "{");
    expect(() => readJournal(home)).toThrow(/unreadable/);
  });
});

describe("replayJournal", () => {
  it("replays only this cluster's entries in one guarded transaction, then removes them", () => {
    recordUndo(home, CLUSTER, { kind: "grant_flags", grantId: GRANT, prior: { can_service: false } });
    recordUndo(home, CLUSTER, { kind: "business_grant", grantId: GRANT, revokedBy: ACTOR });
    recordUndo(home, OTHER, { kind: "place_active", placeId: PLACE, tenantId: BUSINESS, prior: true });
    const ran: string[] = [];
    const result = replayJournal({ home, systemIdentifier: CLUSTER, run: (sql: string) => { ran.push(sql); return ""; } });
    expect(result).toEqual({ replayed: 2, kinds: { grant_flags: 1, business_grant: 1 }, otherCluster: 1 });
    expect(ran).toHaveLength(1);
    expect(ran[0]).toContain(`<> '${CLUSTER}' THEN`);
    expect(ran[0]).not.toContain(PLACE);
    expect(readJournal(home).map(({ entry }) => entry.systemIdentifier)).toEqual([OTHER]);
  });

  it("keeps every entry when the replay fails", () => {
    recordUndo(home, CLUSTER, { kind: "place_active", placeId: PLACE, tenantId: BUSINESS, prior: true });
    expect(() => replayJournal({ home, systemIdentifier: CLUSTER, run: () => { throw new Error("CLUSTER_MISMATCH"); } }))
      .toThrow(/CLUSTER_MISMATCH/);
    expect(readJournal(home)).toHaveLength(1);
  });

  it("runs nothing for an empty journal", () => {
    const ran: string[] = [];
    expect(replayJournal({ home, systemIdentifier: CLUSTER, run: (sql: string) => { ran.push(sql); return ""; } }))
      .toEqual({ replayed: 0, kinds: {}, otherCluster: 0 });
    expect(ran).toEqual([]);
  });
});

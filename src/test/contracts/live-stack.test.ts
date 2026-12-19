// The runner-side target check, with no database: the canonical database URL
// must reach the project's own container, running from the data directory on the
// project's volume, before a marker is issued or the journal is replayed. The readers are injected; scripts/local/live-stack.mjs wires
// the real ones.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_DIRECTORY, DB_CONTAINER, pinnedPsql } from "../../../scripts/db/stack.mjs";
import { CANDIDATE } from "../../../scripts/local/candidate-target.mjs";
import { fixtureId, readJournal, recordUndo } from "../../../scripts/local/live-journal.mjs";
import { confirmCluster, stackReaders, verifyLiveTarget } from "../../../scripts/local/live-stack.mjs";


const CLUSTER = "7000000000000000001";
const OWNED = { networkId: "net-1", containers: { db: { id: "id-db", startedAt: "t" } } };
const RUN = "mxzz0001-0123456789ab";
const GRANT = fixtureId(RUN, "grant-a1");
const PLACE = "3c0ffee0-aaaa-4bbb-8ccc-dddddddddddd";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "live-stack-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function harness(read: { container?: string; url?: string } = {}) {
  const calls = { replay: [] as string[], issued: [] as unknown[], log: [] as string[] };
  const options = {
    home,
    log: (line: string) => calls.log.push(line),
    read: {
      container: vi.fn(() => read.container ?? `${CLUSTER}|${DATA_DIRECTORY}`),
      url: vi.fn(() => read.url ?? CLUSTER),
      replay: vi.fn((sql: string) => { calls.replay.push(sql); return "LIVE_JOURNAL_OUTCOME|1|0\n"; }),
      sql: vi.fn(() => { throw new Error("no suite SQL in these tests"); }),
    },
    issue: vi.fn((record: unknown) => { calls.issued.push(record); return "a".repeat(64); }),
  };
  return { calls, options };
}

describe("verifyLiveTarget", () => {
  it("refuses a database URL that reaches another cluster, before any replay or marker", () => {
    recordUndo(home, CLUSTER, { kind: "place_active", runId: RUN, placeId: PLACE, tenantId: fixtureId(RUN, "business-a"), prior: true, changed: false });
    const { calls, options } = harness({ url: "7000000000000000002" });
    expect(() => verifyLiveTarget(OWNED, options)).toThrow(/^REFUSING: the database URL reaches another cluster/);
    expect(options.read.url).toHaveBeenCalledWith(CANDIDATE.db);
    expect(calls.replay).toEqual([]);
    expect(calls.issued).toEqual([]);
    expect(readJournal(home)).toHaveLength(1);
  });

  it("refuses when the container's cluster id is not a number, even if both reads agree", () => {
    const { calls, options } = harness({ container: `|${DATA_DIRECTORY}`, url: "" });
    expect(() => verifyLiveTarget(OWNED, options)).toThrow(/^REFUSING: the database URL reaches another cluster/);
    expect(calls.replay).toEqual([]);
    expect(calls.issued).toEqual([]);
  });

  it("refuses a cluster that does not run from the data directory on the project's volume, before any marker or replay", () => {
    recordUndo(home, CLUSTER, { kind: "place_active", runId: RUN, placeId: PLACE, tenantId: fixtureId(RUN, "business-a"), prior: true, changed: false });
    for (const container of [`${CLUSTER}|/srv/elsewhere`, CLUSTER, `${CLUSTER}|${DATA_DIRECTORY}|x`]) {
      const { calls, options } = harness({ container });
      expect(() => verifyLiveTarget(OWNED, options)).toThrow(/^REFUSING: the database container's cluster does not run from \/var\/lib\/postgresql\/data/);
      expect(calls.replay).toEqual([]);
      expect(calls.issued).toEqual([]);
    }
    expect(readJournal(home)).toHaveLength(1);
  });

  it("replays nothing when the caller's pre-replay check refuses, and keeps the entry", () => {
    recordUndo(home, CLUSTER, { kind: "grant_flags", runId: RUN, grantId: GRANT, prior: { can_service: false }, changed: { can_service: true } });
    const { calls, options } = harness();
    const beforeReplay = vi.fn(() => { throw new Error("REFUSING: the run record does not match"); });
    expect(() => verifyLiveTarget(OWNED, { ...options, beforeReplay })).toThrow(/REFUSING: the run record does not match/);
    expect(beforeReplay).toHaveBeenCalledWith("a".repeat(64));
    expect(calls.replay).toEqual([]);
    expect(readJournal(home)).toHaveLength(1);
  });

  it("stops when the journal replay fails, and keeps the entry", () => {
    recordUndo(home, CLUSTER, { kind: "grant_flags", runId: RUN, grantId: GRANT, prior: { can_service: false }, changed: { can_service: true } });
    const { options } = harness();
    options.read.replay.mockImplementation(() => { throw new Error("psql failed"); });
    expect(() => verifyLiveTarget(OWNED, options)).toThrow(/psql failed/);
    expect(readJournal(home)).toHaveLength(1);
  });

  it("issues a marker bound to the canonical URLs, cluster and containers, then replays this cluster's journal", () => {
    recordUndo(home, CLUSTER, { kind: "grant_flags", runId: RUN, grantId: GRANT, prior: { can_service: false }, changed: { can_service: true } });
    const { calls, options } = harness();
    expect(verifyLiveTarget(OWNED, options)).toEqual({ marker: "a".repeat(64), systemIdentifier: CLUSTER });
    expect(calls.replay).toHaveLength(1);
    expect(calls.replay[0]).toContain("LIVE_JOURNAL_CONFLICT");
    expect(calls.issued).toEqual([{
      home, apiUrl: CANDIDATE.api, dbUrl: CANDIDATE.db, systemIdentifier: CLUSTER, ...OWNED,
    }]);
    expect(calls.log[0]).toBe(`verify:phase stack: cluster ${CLUSTER} behind 127.0.0.1:58322 runs from ${DATA_DIRECTORY} on the project's volume`);
    expect(calls.log[2]).toBe(`verify:phase live: journal before the run: restored 1, already at prior 0, absent 0 of 1 recorded change(s) (1 grant_flags) on cluster ${CLUSTER}`);
    expect(readJournal(home)).toEqual([]);
  });

  it("with an empty journal, replays nothing and says restored 0", () => {
    const { calls, options } = harness();
    verifyLiveTarget(OWNED, options);
    expect(calls.replay).toEqual([]);
    expect(calls.log[2]).toBe(`verify:phase live: journal before the run: restored 0, already at prior 0, absent 0 of 0 recorded change(s) (nothing) on cluster ${CLUSTER}`);
  });
});

describe("the stack readers and the SQL-only cluster check", () => {
  const CONTAINER_ID = "c".repeat(64);
  const owned = { networkId: "net-1", containers: { [DB_CONTAINER]: { id: CONTAINER_ID, startedAt: "t" } } };
  const containersUsed: string[] = [];
  const exec = (_args: string[], _input: string | undefined, container: string) => { containersUsed.push(container); return CLUSTER; };
  beforeEach(() => { containersUsed.length = 0; });

  it("run psql in the inspected database container by its full id, never by name", () => {
    const read = stackReaders(owned, exec);
    expect(read.container()).toBe(CLUSTER);
    read.sql("select 1;");
    read.replay("select 2;");
    expect(containersUsed).toEqual([CONTAINER_ID, CONTAINER_ID, CONTAINER_ID]);
  });

  it("refuse to pin psql without the inspected container's full id", () => {
    for (const containers of [{}, { [DB_CONTAINER]: { id: DB_CONTAINER } }, { [DB_CONTAINER]: { id: "c".repeat(12) } }]) {
      expect(() => pinnedPsql({ containers }, exec)).toThrow(/^REFUSING: the inspected database container has no full container id/);
    }
    expect(containersUsed).toEqual([]);
  });

  it("refuse a SQL-only run whose database URL reaches another cluster, and pass the matching one", () => {
    const log: string[] = [];
    const read = (url: string) => ({ container: () => `${CLUSTER}|${DATA_DIRECTORY}`, url: () => url });
    expect(() => confirmCluster({ log: (line: string) => log.push(line), read: read("7000000000000000002") }))
      .toThrow(/^REFUSING: the database URL reaches another cluster/);
    expect(confirmCluster({ log: (line: string) => log.push(line), read: read(CLUSTER) })).toBe(CLUSTER);
    expect(log).toEqual([`verify:phase stack: cluster ${CLUSTER} behind 127.0.0.1:58322 runs from ${DATA_DIRECTORY} on the project's volume`]);
  });
});

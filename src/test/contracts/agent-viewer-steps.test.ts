// The in-environment steps of `pnpm agent:viewer` on a recording fake of the stack
// (./fake-stack.harness): the run record is on disk, pending, before the first Auth
// write; a failed write rolls the run back, and the run record this step wrote is
// removed only once that rollback is confirmed; a pending record left by a killed
// run is cleaned up from the record alone.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { viewerPaths } from "../../../scripts/local/agent-viewer-files.mjs";
import { checkViewer, cleanupViewer, provisionViewer } from "../../../scripts/local/agent-viewer-steps";
import { provisioningIds } from "../fixtures/pilot-fresh-env";
import { witnessFor } from "../fixtures/pilot-fresh-guarded";
import { fakeStack } from "./fake-stack.harness";

type RunFile = Record<string, unknown> & { state?: string; email?: string; run: Record<string, unknown> & { runId: string; ids: Record<string, unknown> } };
const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as RunFile;

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agent-viewer-steps-"));
  mkdirSync(join(home, ".cache/terroir-rebuild"), { recursive: true });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe("agent:viewer steps", () => {
  it("provisions, records the run, and cleans it up with its files", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    const record = JSON.parse(readFileSync(paths.run, "utf8"));
    expect(record.run.systemIdentifier).toBe("7400000000000000001");
    expect(readFileSync(paths.run, "utf8")).not.toMatch(/password|Terroir1-/);
    await cleanupViewer(paths.run, stack.deps);
    expect(existsSync(paths.run)).toBe(false);
    expect(existsSync(paths.credentials)).toBe(false);
    expect(stack.db.users.size).toBe(0);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("removes the run record it wrote once the rollback after a failed credentials write is confirmed", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    writeFileSync(paths.credentials, "someone else's file");
    await expect(provisionViewer(paths.credentials, paths.run, stack.deps)).rejects.toThrow(/EEXIST/);
    expect(existsSync(paths.run)).toBe(false);
    expect(readFileSync(paths.credentials, "utf8")).toBe("someone else's file");
    expect(stack.db.users.size).toBe(0);
  });

  it("keeps the run record when the rollback fails, and a later cleanup from it finishes the job", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    writeFileSync(paths.credentials, "someone else's file");
    stack.hooks.deleteStatus = (id) => (id.endsWith("000000000007") ? 500 : 200);
    await expect(provisionViewer(paths.credentials, paths.run, stack.deps))
      .rejects.toThrow(/EEXIST.* The rollback also failed; the run record stays at .*agent-viewer\.run\.json for pnpm agent:viewer cleanup: .*"agent"/);
    expect(existsSync(paths.run)).toBe(true);
    expect(stack.db.users.size).toBe(1);
    stack.hooks.deleteStatus = () => 200;
    await cleanupViewer(paths.run, stack.deps);
    expect(existsSync(paths.run)).toBe(false);
    expect(readFileSync(paths.credentials, "utf8")).toBe("someone else's file");
    expect(stack.db.users.size).toBe(0);
  });

  it("never removes a run record it did not write", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    writeFileSync(paths.run, "an earlier record");
    await expect(provisionViewer(paths.credentials, paths.run, stack.deps)).rejects.toThrow(/EEXIST/);
    expect(readFileSync(paths.run, "utf8")).toBe("an earlier record");
    expect(existsSync(paths.credentials)).toBe(false);
    expect(stack.db.users.size).toBe(0);
  });

  it("checks a rejected record read-only and changes nothing, so the command never replays or cleans up after it", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    await expect(checkViewer(paths.run, stack.deps)).resolves.toBeUndefined();
    const record = JSON.parse(readFileSync(paths.run, "utf8"));
    stack.db.users.set(record.run.authUserIds.a1, "someone-else@example.test");
    stack.log.sql.length = 0;
    stack.log.sent.length = 0;
    await expect(checkViewer(paths.run, stack.deps)).rejects.toThrow(/^REFUSING: the run record does not match the verified database; nothing was changed/);
    expect(stack.log.sql).toEqual([]);
    expect(stack.log.sent.filter((sent) => sent.method !== "GET")).toEqual([]);
    expect(stack.db.users.size).toBe(7);
    expect(existsSync(paths.run)).toBe(true);
  });

  it("has the pending record on disk, naming the run's ids, while the first user exists (the review's probe)", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    let seen: RunFile | null = null;
    stack.hooks.created = (n) => { if (n === 1) seen = existsSync(paths.run) ? read(paths.run) : null; };
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    expect(seen).not.toBeNull();
    const pending = seen!;
    expect(Object.keys(pending).sort()).toEqual(["credentials", "email", "kind", "run", "state", "witnesses"]);
    expect(pending.state).toBe("pending");
    // The batch's witness token was recorded before the witness was written.
    expect(pending.witnesses).toEqual([expect.stringMatching(/^[0-9a-f]{24}$/)]);
    expect(Object.keys(pending.run).sort()).toEqual(["ids", "runId", "systemIdentifier"]);
    expect(pending.run.ids).toEqual(provisioningIds(pending.run.runId));
    expect(pending.email).toBe(`pilot-fresh-${pending.run.runId}-agent@example.test`);
    const complete = read(paths.run);
    expect(complete.state).toBe("complete");
    expect(complete.run.runId).toBe(pending.run.runId);
    expect(readdirSync(join(home, ".cache/terroir-rebuild")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("cleans up a run killed after provisioning from its pending record alone, checking it read-only first", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    let pending = "";
    stack.hooks.created = (n) => { if (n === 7) pending = readFileSync(paths.run, "utf8"); };
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    // A process killed before the record was completed: the pending record, no credentials.
    writeFileSync(paths.run, pending);
    rmSync(paths.credentials);
    stack.log.sql.length = 0;
    await checkViewer(paths.run, stack.deps);
    expect(stack.log.sql).toEqual([]);
    await cleanupViewer(paths.run, stack.deps);
    expect(stack.log.sql.some((sql) => sql.includes("DO $record_check$"))).toBe(true);
    expect(existsSync(paths.run)).toBe(false);
    expect(stack.db.users.size).toBe(0);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("keeps the pending record when a part-way failure cannot be rolled back, and cleanup removes exactly those users", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    stack.hooks.createStatus = (n) => (n === 4 ? 500 : 200);
    stack.hooks.deleteStatus = () => 500;
    await expect(provisionViewer(paths.credentials, paths.run, stack.deps))
      .rejects.toThrow(/The pending run record stays at .*agent-viewer\.run\.json for pnpm agent:viewer cleanup/);
    expect(read(paths.run).state).toBe("pending");
    expect(stack.db.users.size).toBe(3);
    stack.hooks.deleteStatus = () => 200;
    await cleanupViewer(paths.run, stack.deps);
    expect(existsSync(paths.run)).toBe(false);
    expect(stack.db.users.size).toBe(0);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("removes the pending record after a part-way failure only once the rollback is confirmed", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    stack.hooks.createStatus = (n) => (n === 4 ? 500 : 200);
    await expect(provisionViewer(paths.credentials, paths.run, stack.deps)).rejects.toThrow(/Auth creation failed/);
    expect(existsSync(paths.run)).toBe(false);
    expect(stack.db.users.size).toBe(0);
  });

  it("refuses a pending record with fewer users when the run's provisioning committed, and changes nothing", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    let pending = "";
    stack.hooks.created = (n) => { if (n === 7) pending = readFileSync(paths.run, "utf8"); };
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    writeFileSync(paths.run, pending);
    // One user removed by hand after the provisioning committed: the user count alone would read as a part-way setup.
    const [gone] = [...stack.db.users.keys()];
    stack.db.users.delete(gone);
    stack.log.sql.length = 0;
    stack.log.sent.length = 0;
    await expect(checkViewer(paths.run, stack.deps)).rejects.toThrow(/^REFUSING: the pending fresh pilot run record has 6 of 7 Auth users, but its provisioning committed/);
    await expect(cleanupViewer(paths.run, stack.deps)).rejects.toThrow(/^REFUSING: the pending fresh pilot run record has 6 of 7 Auth users, but its provisioning committed/);
    expect(stack.log.sql).toEqual([]);
    expect(stack.log.sent.filter((sent) => sent.method !== "GET")).toEqual([]);
    expect(stack.db.users.size).toBe(6);
    expect(read(paths.run).state).toBe("pending");
  });

  it("refuses a pending record of another cluster or with ids that are not its run's, and changes nothing", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    let pending = {} as RunFile;
    stack.hooks.created = (n) => { if (n === 7) pending = read(paths.run); };
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    for (const run of [
      { ...pending.run, systemIdentifier: "7400000000000000002" },
      { ...pending.run, ids: { ...pending.run.ids, groupId: provisioningIds("zz0000000000-0123456789ab").groupId } },
    ]) {
      writeFileSync(paths.run, JSON.stringify({ ...pending, run }));
      stack.log.sql.length = 0;
      await expect(cleanupViewer(paths.run, stack.deps)).rejects.toThrow(/^REFUSING: the pending fresh pilot run record (was written against cluster|names ids that are not)/);
      expect(stack.log.sql).toEqual([]);
      expect(stack.db.users.size).toBe(7);
    }
  });
});

// A process killed at any point of a witness's life leaves the witness user and its
// restaurant behind. Each case snapshots the database model and the files at one
// point, lets the run finish, puts the snapshot back (what a kill there leaves) and
// runs the cleanup from the run record alone: nothing may be left.
const WITNESS_INSERT = /^INSERT INTO auth\.users [\s\S]*'pilot-fresh-witness-([0-9a-f]{24})@example\.test'/;

type Stack = ReturnType<typeof fakeStack>;
type Paths = ReturnType<typeof viewerPaths>;
type Snapshot = { users: Map<string, string>; restaurants: [string, { name: string; member: string | null }][]; groups: Set<string>; files: (string | null)[] };

const fileOf = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
function snapshot(stack: Stack, paths: Paths): Snapshot {
  return {
    users: new Map(stack.db.users),
    restaurants: [...stack.db.restaurants].map(([id, row]) => [id, { ...row }]),
    groups: new Set(stack.db.groups),
    files: [fileOf(paths.run), fileOf(paths.credentials)],
  };
}
function restore(stack: Stack, paths: Paths, killed: Snapshot): void {
  stack.db.users = new Map(killed.users);
  stack.db.restaurants = new Map(killed.restaurants);
  stack.db.groups = new Set(killed.groups);
  [paths.run, paths.credentials].forEach((path, i) => {
    const body = killed.files[i];
    if (body === null) rmSync(path, { force: true });
    else writeFileSync(path, body);
  });
}
async function cleanedFromRecord(stack: Stack, paths: Paths, killed: Snapshot | null): Promise<void> {
  expect(killed).not.toBeNull();
  restore(stack, paths, killed!);
  expect([...stack.db.users.values()].some((email) => email.startsWith("pilot-fresh-witness-"))).toBe(true);
  stack.hooks.sql = () => undefined;
  stack.hooks.created = () => undefined;
  stack.hooks.authRead = () => undefined;
  stack.hooks.createStatus = () => 200;
  stack.hooks.deleteStatus = () => 200;
  await checkViewer(paths.run, stack.deps);
  await cleanupViewer(paths.run, stack.deps);
  expect(existsSync(paths.run)).toBe(false);
  expect(stack.db.users.size).toBe(0);
  expect(stack.db.restaurants.size).toBe(0);
  expect(stack.db.groups.size).toBe(0);
}

describe("agent:viewer witness kill points", () => {
  it("records the witness token in the pending record before the witness user is written", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    let killed: Snapshot | null = null;
    let token = "";
    stack.hooks.sql = (sql) => {
      const insert = sql.match(WITNESS_INSERT);
      if (insert && killed === null) { token = insert[1]; killed = snapshot(stack, paths); }
    };
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    expect(killed!.users.size).toBe(0);
    expect(JSON.parse(killed!.files[0]!)).toMatchObject({ state: "pending", witnesses: [token] });
    // The kill came after the insert was sent: the witness exists, and the record names it.
    restore(stack, paths, killed!);
    stack.hooks.sql = () => undefined;
    const armed = witnessFor(token);
    stack.db.users.set(armed.userId, armed.email);
    stack.db.restaurants.set("00000000-0000-4000-7000-999999999999", { name: armed.name, member: armed.userId });
    await cleanupViewer(paths.run, stack.deps);
    expect(existsSync(paths.run)).toBe(false);
    expect(stack.db.users.size).toBe(0);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("cleans up a run killed after its witness was read and before the first create", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    let killed: Snapshot | null = null;
    stack.hooks.authRead = (n) => { if (n === 1) killed = snapshot(stack, paths); };
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    await cleanedFromRecord(stack, paths, killed);
  });

  it.each([1, 4, 7])("cleans up a run killed after create %i, witness included", async (at) => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    let killed: Snapshot | null = null;
    stack.hooks.created = (n) => { if (n === at) killed = snapshot(stack, paths); };
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    await cleanedFromRecord(stack, paths, killed);
  });

  it("cleans up a run killed inside the rollback batch of a part-way failure", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    let killed: Snapshot | null = null;
    stack.hooks.createStatus = (n) => (n === 4 ? 500 : 200);
    stack.hooks.deleteStatus = () => { killed ??= snapshot(stack, paths); return 200; };
    await expect(provisionViewer(paths.credentials, paths.run, stack.deps)).rejects.toThrow(/Auth creation failed/);
    expect(JSON.parse(killed!.files[0]!).witnesses).toHaveLength(2);
    await cleanedFromRecord(stack, paths, killed);
  });

  it("cleans up a run killed inside the cleanup batch of a complete record", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    let killed: Snapshot | null = null;
    stack.hooks.deleteStatus = () => { killed ??= snapshot(stack, paths); return 200; };
    await cleanupViewer(paths.run, stack.deps);
    expect(JSON.parse(killed!.files[0]!)).toMatchObject({ state: "complete", witnesses: [expect.any(String), expect.any(String)] });
    await cleanedFromRecord(stack, paths, killed);
  });

  it("refuses to remove a recorded witness whose user holds another email, and changes nothing", async () => {
    const stack = fakeStack(home);
    const paths = viewerPaths(home);
    await provisionViewer(paths.credentials, paths.run, stack.deps);
    const [token] = read(paths.run).witnesses as string[];
    const armed = witnessFor(token);
    stack.db.users.set(armed.userId, "someone-else@example.test");
    stack.log.sql.length = 0;
    await expect(checkViewer(paths.run, stack.deps)).rejects.toThrow(/^REFUSING: the recorded witness user .* holds another email/);
    await expect(cleanupViewer(paths.run, stack.deps)).rejects.toThrow(/^REFUSING: the recorded witness user .* holds another email/);
    expect(stack.log.sql).toEqual([]);
    expect(stack.db.users.get(armed.userId)).toBe("someone-else@example.test");
    expect(existsSync(paths.run)).toBe(true);
  });
});

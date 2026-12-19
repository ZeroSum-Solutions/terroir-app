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
    expect(Object.keys(pending).sort()).toEqual(["credentials", "email", "kind", "run", "state"]);
    expect(pending.state).toBe("pending");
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

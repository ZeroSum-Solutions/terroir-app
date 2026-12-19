// The in-environment steps of `pnpm agent:viewer` on a recording fake of the stack
// (./fake-stack.harness): a failed write rolls the run back, and the run record this
// step wrote is removed only once that rollback is confirmed.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { viewerPaths } from "../../../scripts/local/agent-viewer-files.mjs";
import { checkViewer, cleanupViewer, provisionViewer } from "../../../scripts/local/agent-viewer-steps";
import { fakeStack } from "./fake-stack.harness";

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
});

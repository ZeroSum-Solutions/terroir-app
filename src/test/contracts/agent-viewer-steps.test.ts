// The in-environment steps of `pnpm agent:viewer` on a recording fake of the stack
// (./fake-stack.harness): a failed write rolls the run back, and the run record this
// step wrote is removed only once that rollback is confirmed.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { viewerPaths } from "../../../scripts/local/agent-viewer-files.mjs";
import { cleanupViewer, provisionViewer } from "../../../scripts/local/agent-viewer-steps";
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
});

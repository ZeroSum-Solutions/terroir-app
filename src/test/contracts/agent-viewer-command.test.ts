// `pnpm agent:viewer`, with no database: its arguments, and the files it writes and
// removes. The live part (lock, stack checks, marker, fixture) is the same path the
// live suites take; see live-stack.test.ts and pilot-fresh-guard.test.ts.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CREDENTIALS_KIND, RUN_KIND, assertCanProvision, credentialsFor, readRunRecord, removeViewerFiles, viewerPaths, writeExclusive,
} from "../../../scripts/local/agent-viewer-files.mjs";
import { parseViewerArgs, runViewer } from "../../../scripts/local/agent-viewer.mjs";
import { REPO_ROOT } from "../../../scripts/local/candidate-target.mjs";
import { runBounded } from "../bounded-child";

const RUN_ID = "mjabc123-0123456789ab";
const EMAIL = `pilot-fresh-${RUN_ID}-agent@example.test`;
const RUN = { runId: RUN_ID, systemIdentifier: "7400000000000000001", authUserIds: {}, signupRestaurantIds: {}, ids: {} };

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agent-viewer-"));
  mkdirSync(join(home, ".cache/terroir-rebuild"), { recursive: true });
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe("parseViewerArgs", () => {
  it("accepts provision (with an optional absolute --out) and cleanup", () => {
    expect(parseViewerArgs(["provision"])).toEqual({ action: "provision", out: undefined });
    expect(parseViewerArgs(["provision", "--out=/abs/viewer.json"])).toEqual({ action: "provision", out: "/abs/viewer.json" });
    expect(parseViewerArgs(["cleanup"])).toEqual({ action: "cleanup", out: undefined });
  });

  it("refuses anything else", () => {
    for (const argv of [[], ["delete"], ["provision", "--out=relative.json"], ["cleanup", "--out=/abs"], ["provision", "--force"]]) {
      expect(() => parseViewerArgs(argv), argv.join(" ")).toThrow(/usage|REFUSING/);
    }
  });
});

describe("provisioning files", () => {
  it("refuses to replace an existing credentials file or an unfinished run", () => {
    const paths = viewerPaths(home);
    expect(() => assertCanProvision(paths)).not.toThrow();
    writeFileSync(paths.credentials, "{}");
    expect(() => assertCanProvision(paths)).toThrow(/already exists/);
    rmSync(paths.credentials);
    writeFileSync(paths.run, "{}");
    expect(() => assertCanProvision(paths)).toThrow(/agent:viewer cleanup/);
  });

  it("writes each file once, mode 0600, and never through a symlink", () => {
    const { credentials } = viewerPaths(home);
    writeExclusive(credentials, credentialsFor({ email: EMAIL, password: "synthetic" }));
    expect(statSync(credentials).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(credentials, "utf8"))).toEqual({
      kind: CREDENTIALS_KIND, origin: "http://127.0.0.1:3140", email: EMAIL, password: "synthetic",
    });
    expect(() => writeExclusive(credentials, {})).toThrow(/EEXIST/);
    const link = join(home, "link.json");
    symlinkSync(join(home, "elsewhere.json"), link);
    expect(() => writeExclusive(link, {})).toThrow();
    expect(existsSync(join(home, "elsewhere.json"))).toBe(false);
  });
});

describe("cleanup files", () => {
  it("reads only a run record this command wrote, without a password", () => {
    const { credentials, run } = viewerPaths(home);
    expect(() => readRunRecord(run)).toThrow(/nothing to clean up/);
    writeFileSync(run, JSON.stringify({ kind: RUN_KIND, credentials, email: EMAIL, run: RUN, password: "x" }));
    expect(() => readRunRecord(run)).toThrow(/not a viewer run record/);
    writeFileSync(run, JSON.stringify({ kind: "other", credentials, email: EMAIL, run: RUN }));
    expect(() => readRunRecord(run)).toThrow(/not a viewer run record/);
    writeFileSync(run, JSON.stringify({ kind: RUN_KIND, credentials, email: EMAIL, run: RUN }));
    expect(readRunRecord(run)).toMatchObject({ email: EMAIL });
  });

  it("takes the outer shape exactly: no extra key, every run key, and the run's own viewer email", () => {
    const { credentials, run } = viewerPaths(home);
    const refused = (value: unknown) => {
      writeFileSync(run, JSON.stringify(value));
      expect(() => readRunRecord(run)).toThrow(/not a viewer run record/);
    };
    refused({ kind: RUN_KIND, credentials, email: EMAIL, run: RUN, note: "x" });
    refused({ kind: RUN_KIND, credentials, email: EMAIL, run: { ...RUN, extra: 1 } });
    const { signupRestaurantIds: _dropped, ...older } = RUN;
    refused({ kind: RUN_KIND, credentials, email: EMAIL, run: older });
    refused({ kind: RUN_KIND, credentials, email: "pilot-fresh-other-agent@example.test", run: RUN });
    refused({ kind: RUN_KIND, credentials, email: EMAIL, run: { ...RUN, runId: "../x" } });
    refused({ kind: RUN_KIND, credentials: "relative.json", email: EMAIL, run: RUN });
  });

  it("reads each state with its own exact keys: pending names the run, its cluster and its ids only", () => {
    const { credentials, run } = viewerPaths(home);
    const PENDING = { runId: RUN_ID, systemIdentifier: "7400000000000000001", ids: {} };
    const read = (value: unknown) => {
      writeFileSync(run, JSON.stringify(value));
      return readRunRecord(run);
    };
    expect(read({ kind: RUN_KIND, state: "pending", credentials, email: EMAIL, run: PENDING })).toMatchObject({ state: "pending" });
    expect(read({ kind: RUN_KIND, state: "complete", credentials, email: EMAIL, run: RUN })).toMatchObject({ state: "complete" });
    expect(read({ kind: RUN_KIND, credentials, email: EMAIL, run: RUN })).toMatchObject({ state: "complete" });
    for (const value of [
      { kind: RUN_KIND, state: "pending", credentials, email: EMAIL, run: RUN },
      { kind: RUN_KIND, state: "complete", credentials, email: EMAIL, run: PENDING },
      { kind: RUN_KIND, credentials, email: EMAIL, run: PENDING },
      { kind: RUN_KIND, state: "pending", credentials, email: EMAIL, run: { ...PENDING, authUserIds: {} } },
      { kind: RUN_KIND, state: "pending", credentials, email: EMAIL, run: PENDING, note: "x" },
      { kind: RUN_KIND, state: "done", credentials, email: EMAIL, run: RUN },
      { kind: RUN_KIND, state: "pending", credentials, email: "pilot-fresh-other-agent@example.test", run: PENDING },
    ]) expect(() => read(value), JSON.stringify(value)).toThrow(/not a viewer run record/);
  });

  it("removes the credentials file only when it belongs to the recorded viewer", () => {
    const { credentials, run } = viewerPaths(home);
    writeFileSync(credentials, JSON.stringify(credentialsFor({ email: "someone-else@example.test", password: "p" })));
    writeFileSync(run, "{}");
    removeViewerFiles({ credentials, email: EMAIL }, run);
    expect(existsSync(credentials)).toBe(true);
    expect(existsSync(run)).toBe(false);
    writeFileSync(credentials, JSON.stringify(credentialsFor({ email: EMAIL, password: "p" })));
    removeViewerFiles({ credentials, email: EMAIL }, run);
    expect(existsSync(credentials)).toBe(false);
  });
});

describe("pnpm agent:viewer refusals", () => {
  // Run with a clean environment and a temporary HOME: both refusals come before
  // the stack lock, so no lock directory may appear. Each run took 0.2 s under a full
  // local run; the bound is the 8 s floor for short children (src/test/bounded-child.ts).
  const run = (...args: string[]) => runBounded(process.execPath, ["scripts/local/agent-viewer.mjs", ...args], 8_000, {
    cwd: REPO_ROOT, env: { HOME: home, PATH: process.env.PATH } as unknown as NodeJS.ProcessEnv,
  });
  const lock = () => existsSync(join(home, ".cache/terroir-rebuild/db.lock"));

  it("refuses cleanup with no recorded run before it takes the lock", () => {
    const result = run("cleanup");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/nothing to clean up/);
    expect(lock()).toBe(false);
  });

  it("refuses to provision over an existing credentials file before it takes the lock", () => {
    writeFileSync(viewerPaths(home).credentials, "{}");
    const result = run("provision");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/already exists/);
    expect(lock()).toBe(false);
  });
});

describe("runViewer", () => {
  // The order the command takes: verify (marker, then the hook, then the journal
  // replay), then the action. `verify` here stands in for verifyLiveTarget's order.
  const run = (action: "provision" | "cleanup", failCheck: boolean) => {
    const calls: string[] = [];
    const verify = (_owned: unknown, options?: { beforeReplay?: (marker: string) => void }) => {
      calls.push("marker");
      options?.beforeReplay?.("/marker");
      calls.push("replay");
      return { marker: "/marker" };
    };
    const step = (name: string, _args: string[], _owned: unknown, marker: string) => {
      calls.push(`${name}@${marker}`);
      if (name === "check" && failCheck) throw new Error("agent:viewer check failed (exit 1)");
    };
    let error: unknown;
    try { runViewer({ action, out: undefined, owned: {} as never, verify: verify as never, step }); } catch (caught) { error = caught; }
    return { calls, error };
  };

  it("checks the recorded run with the marker before the journal replay and the cleanup", () => {
    expect(run("cleanup", false)).toEqual({ calls: ["marker", "check@/marker", "replay", "cleanup@/marker"], error: undefined });
  });

  it("stops before the replay and the cleanup when the record is rejected", () => {
    const { calls, error } = run("cleanup", true);
    expect(calls).toEqual(["marker", "check@/marker"]);
    expect(String(error)).toMatch(/check failed/);
  });

  it("provisions with no record check", () => {
    expect(run("provision", false).calls).toEqual(["marker", "replay", "provision@/marker"]);
  });
});

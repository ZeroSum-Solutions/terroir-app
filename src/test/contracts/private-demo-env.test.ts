// @vitest-environment node
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { runBounded } from "@/test/bounded-child";

const ROOT = process.cwd();
const WRAPPER = join(ROOT, "scripts/local/candidate-env.sh");
const KEY = "stub-key-not-real";
const DEMO = { TERROIR_PRIVATE_DEMO_MODEL: "deepseek", DEEPSEEK_API_KEY: KEY, TERROIR_DEMO_VENUES: "x", TERROIR_DEMO_LEDGER: "/nowhere/ledger.json" };
const base = { HOME: process.env.HOME ?? "", PATH: process.env.PATH ?? "" };

/** Runs the wrapper with a caller environment. The command prints which demo variables it can see, never a value. */
function run(command: string[], vars: Record<string, string>) {
  return runBounded("bash", [WRAPPER, ...command], 60_000, { cwd: ROOT, env: { ...base, ...vars } as unknown as NodeJS.ProcessEnv });
}
const SEES = ["node", "-e", "console.log(Object.keys(process.env).filter((k) => /DEEPSEEK|TERROIR_/.test(k)).join())"];

describe("the private demo opt-in on the environment wrapper", () => {
  it("strips the key from every command when the opt-in is absent", () => {
    const result = run(SEES, { DEEPSEEK_API_KEY: KEY, TERROIR_DEMO_VENUES: "x" });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("");
  });

  it.each([
    ["a build", ["pnpm", "build"]],
    ["a test run", ["pnpm", "exec", "vitest", "run", "x"]],
    ["the dev start", ["node", "scripts/local/dev-local.mjs"]],
    ["another node script", ["node", "scripts/local/serve-private.mjs.other"]],
    ["a shell", ["bash", "-c", "env"]],
    ["a command that only mentions it", ["echo", "node", "scripts/local/serve-private.mjs"]],
  ])("refuses the opt-in for %s, before it runs", (_name, command) => {
    const result = run(command, DEMO);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("REFUSING");
    expect(result.stdout).toBe("");
  });

  it("refuses any opt-in value but the exact one", () => {
    expect(run(["node", "scripts/local/serve-private.mjs"], { ...DEMO, TERROIR_PRIVATE_DEMO_MODEL: "on" }).status).toBe(2);
  });

  it("lets only the private start command through, which then stops on its own origin check", () => {
    const result = run(["node", "scripts/local/serve-private.mjs", "--origin=bad"], DEMO);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("private tailnet origin");
    expect(`${result.stdout}${result.stderr}`).not.toContain(KEY);
  });

  it("never lets the server-start script pass the key to the build", () => {
    const source = readFileSync(join(ROOT, "scripts/local/serve-private.mjs"), "utf8");
    expect(source).toMatch(/env: buildEnv/);
    expect(source).toMatch(/\["exec", "next", "start"[^\n]*env \}/);
  });

  it("keeps the clean-environment check closed to the variables unless a caller opts in", async () => {
    const target = await import(join(ROOT, "scripts/local/candidate-target.mjs"));
    const before = { ...process.env };
    try {
      for (const name of Object.keys(process.env)) delete process.env[name];
      Object.assign(process.env, base, DEMO);
      expect(() => target.assertCleanProcessEnvironment()).toThrow("REFUSING");
      expect(() => target.assertCleanProcessEnvironment({ allowPrivateDemo: true })).not.toThrow();
      process.env.TERROIR_PRIVATE_DEMO_MODEL = "on";
      expect(() => target.assertCleanProcessEnvironment({ allowPrivateDemo: true })).toThrow("REFUSING");
    } finally {
      for (const name of Object.keys(process.env)) delete process.env[name];
      Object.assign(process.env, before);
    }
  });

  it("hands the key to no child but the server's own start: not clean, not the status tools, not any argv", () => {
    const dir = mkdtempSync(join(tmpdir(), "demo-children-"));
    const log = join(dir, "log.txt");
    // Stand-ins that record what they were given and, for node, carry on with the real one.
    const record = (tool: string, tail: string) => writeFileSync(join(dir, tool), `#!/bin/sh
if [ -n "$(printenv DEEPSEEK_API_KEY)" ]; then seen=HASKEY; else seen=NOKEY; fi
if [ -n "$(printenv TERROIR_DEMO_LEDGER)" ]; then seen="$seen,LEDGER"; fi
echo "${tool} $seen :: $*" >> ${JSON.stringify(log)}
${tail}
`, { mode: 0o700 });
    record("node", `exec ${JSON.stringify(process.execPath)} "$@"`);
    record("env", 'exec /usr/bin/env "$@"');
    record("supabase", "echo '{}'");
    try {
      chmodSync(dir, 0o700);
      const result = runBounded("bash", [WRAPPER, "node", "scripts/local/serve-private.mjs", "--origin=https://demo.example.ts.net"], 60_000, {
        cwd: ROOT, env: { HOME: process.env.HOME ?? "", PATH: `${dir}:/usr/bin:/bin`, ...DEMO } as unknown as NodeJS.ProcessEnv,
      });
      const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
      const by = (prefix: string) => lines.find((line) => line.startsWith(prefix));
      expect(result.status).toBe(1);
      expect(by("node NOKEY :: scripts/local/candidate-target.mjs clean")).toBeDefined();
      expect(by("supabase NOKEY ::")).toBeDefined();
      expect(by("node HASKEY,LEDGER :: scripts/local/serve-private.mjs")).toBeDefined();
      expect(lines.filter((line) => line.startsWith("supabase") && line.includes("HASKEY"))).toEqual([]);
      expect(by("env ")).toBeDefined();
      expect(lines.filter((line) => line.includes(KEY))).toEqual([]);
      expect(`${result.stdout}${result.stderr}`).not.toContain(KEY);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

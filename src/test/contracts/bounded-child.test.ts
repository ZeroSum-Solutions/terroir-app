// @vitest-environment node
//
// A synchronous child process blocks the vitest worker's event loop, so the test
// timeout cannot fire while it runs: one stalled child pins the worker until the
// CI job is cancelled. Every synchronous child in src goes through the bounded
// helper, which kills it at a required bound and throws a named error.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const HELPER = "src/test/bounded-child.ts";
/** Modules allowed to import the synchronous child APIs directly, with the reason. */
const EXCEPTIONS: Record<string, string> = {
  [HELPER]: "the bounded helper itself",
  "src/test/fixtures/pilot.ts": "live-only fixture: runs only against the local stack, never in CI",
  "src/test/fixtures/pilot-fresh-sql.ts": "live-only fixture: runs only against the local stack, never in CI",
};

// Built in parts so that this file never contains the import it searches for.
const childModule = ["child", "process"].join("_");
const builtin = ["get", "Builtin", "Module"].join("");
const syncNames = new Set(["spawn", "exec", "execFile"].map(name => `${name}Sync`));
const moduleFile = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;
const spec = `["'](?:node:)?${childModule}["']`;
/** Static import and re-export clauses: `import { a as b } from "..."`, `import * as x from`, `export * from`. */
const clauseImport = new RegExp(`\\b(?:import|export)\\s+(?:type\\s+)?([^;"'\`]*?)\\s*from\\s*${spec}`, "gu");
/** Whole-module loads that reach every export: require() and dynamic import(). */
const wholeModule = new RegExp(`\\b(?:require|import)\\s*\\(\\s*${spec}\\s*\\)`, "u");

/** True when an import clause can reach a synchronous child API. */
function clauseReachesSync(clause: string): boolean {
  const named = /\{([^}]*)\}/u.exec(clause);
  const outside = clause.replace(/\{[^}]*\}/u, "").replace(/,/gu, "").trim();
  if (outside) return true; // a default import, `* as name` or `export *` reaches every export
  return (named?.[1] ?? "").split(",")
    .map(part => part.trim().replace(/^type\s+/u, "").split(/\s+as\s+/u)[0].trim())
    .some(name => syncNames.has(name));
}

/** Src modules that import spawnSync, execSync or execFileSync from the child process module. */
function syncChildImporters(root: string): string[] {
  return readdirSync(resolve(root, "src"), { recursive: true, encoding: "utf8" })
    .map(entry => `src/${entry.split("\\").join("/")}`)
    .filter(file => moduleFile.test(file) && !file.includes("node_modules/"))
    .filter(file => {
      const text = readFileSync(resolve(root, file), "utf8");
      return wholeModule.test(text) || [...text.matchAll(clauseImport)].some(match => clauseReachesSync(match[1]));
    })
    .sort();
}

describe("runBounded (src/test/bounded-child.ts)", () => {
  it("fails a stalled child within a few seconds with an error that names the command, the bound and stderr", async () => {
    const { runBounded } = await import("../bounded-child");
    const script = 'process.stderr.write("probe child is stalling\\n"); setTimeout(() => {}, 120000);';
    const started = Date.now();
    let error: unknown;
    try { runBounded(process.execPath, ["-e", script], 2_000); } catch (caught) { error = caught; }
    const elapsed = Date.now() - started;
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain("did not finish within its 2000 ms bound");
    expect(message).toContain(process.execPath);
    expect(message).toContain("probe child is stalling");
    expect(elapsed).toBeLessThan(10_000);
  }, 20_000);

  it("throws a named error when the child is killed by a signal", async () => {
    const { runBounded } = await import("../bounded-child");
    expect(() => runBounded(process.execPath, ["-e", 'process.kill(process.pid, "SIGKILL")'], 10_000))
      .toThrow(/was killed by SIGKILL \(bound 10000 ms\)/u);
  }, 20_000);

  it("returns the plain result of a child that finishes, whatever its exit status", async () => {
    const { runBounded } = await import("../bounded-child");
    const script = 'process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 3;';
    const result = runBounded(process.execPath, ["-e", script], 10_000);
    expect(result.status).toBe(3);
    expect(result.signal).toBeNull();
    expect(result.stdout).toBe("out");
    expect(result.stderr).toBe("err");
  }, 20_000);

  it("names ENOBUFS and the maxBuffer limit when the output overflows, instead of the kill signal", async () => {
    const { runBounded } = await import("../bounded-child");
    const script = 'process.stdout.write("x".repeat(5000));';
    let error: unknown;
    try { runBounded(process.execPath, ["-e", script], 10_000, { maxBuffer: 1000 }); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain("ENOBUFS");
    expect(message).toContain("maxBuffer of 1000 bytes");
    expect(message).toContain(process.execPath);
    expect(message).not.toMatch(/was killed by/u);
  }, 20_000);

  it("refuses a bound that is not a positive whole number of milliseconds", async () => {
    const { runBounded } = await import("../bounded-child");
    for (const bound of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => runBounded(process.execPath, ["-e", ""], bound)).toThrow(/positive whole number/u);
    }
  });
});

describe("synchronous child processes in src", () => {
  it("only the bounded helper and the named live-only fixtures import a synchronous child API", () => {
    expect(syncChildImporters(process.cwd())).toEqual(Object.keys(EXCEPTIONS).sort());
  });

  it("finds every import form that reaches a synchronous child API, and nothing else", () => {
    const dir = mkdtempSync(join(tmpdir(), "bounded-child-guard-"));
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    const mod = (prefix: string) => `"${prefix}${childModule}"`;
    try {
      write("src/a/named.test.ts", `import { spawnSync } from ${mod("node:")};\n`);
      write("src/a/bare.ts", `import { execSync } from ${mod("")};\n`);
      write("src/a/aliased.test.tsx", `import { spawn, execFileSync as run } from ${mod("node:")};\n`);
      write("src/a/multiline.mjs", `import {\n  spawn,\n  spawnSync,\n} from ${mod("node:")};\n`);
      write("src/b/namespace.ts", `import * as cp from ${mod("node:")};\n`);
      write("src/b/default.ts", `import cp from ${mod("")};\n`);
      write("src/b/required.cjs", `const cp = require(${mod("node:")});\n`);
      write("src/b/dynamic.ts", `const cp = await import(${mod("node:")});\n`);
      write("src/b/reexport.ts", `export { spawnSync } from ${mod("node:")};\n`);
      write("src/c/async.test.ts", `import { spawn, execFile } from ${mod("node:")};\n`);
      write("src/c/mention.test.ts", 'const calls = text.match(/\\bspawnSync\\(/gu);\nimport { x } from "./x";\n');
      write("src/c/types.ts", `import type { SpawnSyncReturns } from ${mod("node:")};\n`);
      // Forms the first version of the guard missed.
      write("src/d/default-named.ts", `import { default as cp } from ${mod("node:")};\ncp.execSync("true");\n`);
      write("src/d/template-require.cjs", `const cp = require(\`node:${childModule}\`);\n`);
      write("src/d/builtin-node.ts", `const cp = process.${builtin}(${mod("node:")});\n`);
      write("src/d/builtin-bare.ts", `const cp = process.${builtin}(${mod("")});\n`);
      write("src/d/apostrophe.ts", `import {\n  spawn, // it's async\n  execSync,\n} from ${mod("node:")};\n`);
      write("src/e/apostrophe-async.ts", `import {\n  spawn, // it's async\n  execFile, fork,\n} from ${mod("node:")};\n`);
      expect(syncChildImporters(dir)).toEqual([
        "src/a/aliased.test.tsx", "src/a/bare.ts", "src/a/multiline.mjs", "src/a/named.test.ts",
        "src/b/default.ts", "src/b/dynamic.ts", "src/b/namespace.ts", "src/b/reexport.ts", "src/b/required.cjs",
        "src/d/apostrophe.ts", "src/d/builtin-bare.ts", "src/d/builtin-node.ts", "src/d/default-named.ts",
        "src/d/template-require.cjs",
      ]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

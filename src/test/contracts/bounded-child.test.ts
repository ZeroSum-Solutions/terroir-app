// @vitest-environment node
//
// A synchronous child process blocks the vitest worker's event loop, so the test
// timeout cannot fire while it runs: one stalled child pins the worker until the
// CI job is cancelled. The boundary is the runtime guard (src/test/child-guard.ts,
// installed first by vitest.setup.ts; see contracts/child-guard.test.ts): any
// synchronous child without a positive whole-number timeout throws before it
// starts. The text scan below is only a fast lint for the plain import forms, so
// that src code reaches for runBounded(); it cannot see an escaped or computed
// module name, and it does not need to.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const HELPER = "src/test/bounded-child.ts";
/** Modules allowed to import the synchronous child APIs directly, with the reason. */
const EXCEPTIONS: Record<string, string> = {
  [HELPER]: "the bounded helper itself",
  "src/test/child-guard.ts": "the runtime guard itself: it wraps the synchronous APIs on the module object",
  "src/test/fixtures/pilot.ts": "live-only fixture: runs only against the local stack, never in CI",
  "src/test/fixtures/pilot-fresh-sql.ts": "live-only fixture: runs only against the local stack, never in CI",
};

// Built in parts so that this file never contains the names it searches for.
const childModule = ["child", "process"].join("_");
const builtin = ["get", "Builtin", "Module"].join("");
/** The only names a module outside the exceptions may import: none of them blocks the event loop. */
const asyncNames = new Set(["spawn", "exec", "execFile", "fork"]);
const moduleFile = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u;
const identifier = "[A-Za-z_$][\\w$]*";
/** One specifier inside the braces: `name`, `name as alias`, or a type-only `type Name`. */
const specifier = new RegExp(`^(?:(type)\\s+)?(${identifier})(?:\\s+as\\s+${identifier})?$`, "u");
/** A plain static named import from the child module, at the start of a line of comment-free text. */
const namedImport = new RegExp(
  `^[ \\t]*import\\s+(type\\b\\s*)?\\{([^{}"'\`]*)\\}\\s*from\\s*(["'])(?:node:)?${childModule}\\3`,
  "gmu",
);

/**
 * Replaces each comment with a space (keeping its line breaks), so that a quote
 * inside a comment cannot hide an import clause. Strings and template literals
 * are copied as they are. Regular expression literals are not recognised; the
 * guard counts mentions in the raw text, so a stripped mention still counts.
 */
function stripComments(text: string): string {
  let out = "";
  let i = 0;
  let braces = 0;
  const templates: number[] = []; // brace depth at which each open `${` closes
  const scanTemplate = () => { // i is just past a backtick or a closing `}` of `${...}`
    const start = i;
    while (i < text.length && text[i] !== "`" && !(text[i] === "$" && text[i + 1] === "{")) i += text[i] === "\\" ? 2 : 1;
    if (text[i] === "$") { templates.push(braces); i += 2; } else i += 1;
    out += text.slice(start, i);
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      const stop = text.indexOf("\n", i);
      i = stop < 0 ? text.length : stop;
      out += " ";
    } else if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      const stop = close < 0 ? text.length : close + 2;
      out += ` ${text.slice(i, stop).replace(/[^\n]/gu, "")}`;
      i = stop;
    } else if (ch === '"' || ch === "'") {
      const start = i;
      i += 1;
      while (i < text.length && text[i] !== ch && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      i += 1;
      out += text.slice(start, i);
    } else if (ch === "`") {
      out += ch;
      i += 1;
      scanTemplate();
    } else if (ch === "}" && templates.length && templates[templates.length - 1] === braces) {
      templates.pop();
      out += ch;
      i += 1;
      scanTemplate();
    } else {
      if (ch === "{") braces += 1;
      if (ch === "}") braces -= 1;
      out += ch;
      i += 1;
    }
  }
  return out;
}

/**
 * True when a module can reach the child module in any way other than a plain
 * static named import of asynchronous names (or of types only). It fails closed:
 * every raw mention of the module name must sit in an import the guard parsed
 * completely, so a require, a template literal, a dynamic import, a default or
 * namespace import, a re-export, a builtin-module lookup or a mention in a
 * comment all count as a reach.
 */
function reachesChildModule(text: string): boolean {
  if (text.includes(builtin)) return true;
  const mentions = text.split(childModule).length - 1;
  if (mentions === 0) return false;
  let parsed = 0;
  for (const match of stripComments(text).matchAll(namedImport)) {
    const typeOnly = match[1] !== undefined;
    const names = match[2].split(",").map(part => part.trim()).filter(Boolean);
    const allowed = names.every(part => {
      const found = specifier.exec(part);
      return found !== null && (typeOnly || found[1] === "type" || asyncNames.has(found[2]));
    });
    if (!allowed) return true;
    parsed += 1;
  }
  return parsed !== mentions;
}

/** Src modules that can reach the child module beyond its asynchronous names. */
function syncChildImporters(root: string): string[] {
  return readdirSync(resolve(root, "src"), { recursive: true, encoding: "utf8" })
    .map(entry => `src/${entry.split("\\").join("/")}`)
    .filter(file => moduleFile.test(file) && !file.includes("node_modules/"))
    .filter(file => reachesChildModule(textOrEmpty(resolve(root, file))))
    .sort();
}

/** A module's text; empty for one deleted since the listing (another suite's temporary files). */
function textOrEmpty(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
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

  it("flags every form that reaches the child module beyond its asynchronous names, and nothing else", () => {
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
      write("src/d/string-splice.ts", `const s = "import { spawn } from /*";\nrequire(/* */ ${mod("node:")});\n`);
      write("src/d/comment-mention.ts", `// reaches ${childModule} elsewhere\nexport const x = 1;\n`);
      write("src/d/side-effect.ts", `import ${mod("node:")};\n`);
      write("src/e/inline-type.ts", `import { spawn, type SpawnSyncReturns } from '${childModule}';\n`);
      write("src/e/apostrophe-async.ts", `import {\n  spawn, // it's async\n  execFile, fork,\n} from ${mod("node:")};\n`);
      expect(syncChildImporters(dir)).toEqual([
        "src/a/aliased.test.tsx", "src/a/bare.ts", "src/a/multiline.mjs", "src/a/named.test.ts",
        "src/b/default.ts", "src/b/dynamic.ts", "src/b/namespace.ts", "src/b/reexport.ts", "src/b/required.cjs",
        "src/d/apostrophe.ts", "src/d/builtin-bare.ts", "src/d/builtin-node.ts", "src/d/comment-mention.ts",
        "src/d/default-named.ts", "src/d/side-effect.ts", "src/d/string-splice.ts", "src/d/template-require.cjs",
      ]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const listPath = "scripts/ci/live-db-suites.txt";
// Built in two parts so that this file never contains the guard text it searches for.
const guardText = ["MANDATORY", "live-DB suite"].join(" ");
const testFile = /\.test\.(?:ts|tsx)$/u;
const moduleFile = /\.(?:ts|tsx|mts|js|jsx|mjs)$/u;
/** Local import specifiers: static, side-effect, dynamic and re-export forms. */
const importSpec = /\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s+["']([^"']+)["']/gu;
const extensions = ["", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx", "/index.js"];

function listed(root: string): string[] {
  return readFileSync(resolve(root, listPath), "utf8").split("\n")
    .map(line => line.trim()).filter(line => line && !line.startsWith("#"));
}

/** Repository-relative files a module imports from this repository: relative paths and the @/ alias. */
function localImports(root: string, file: string, text: string): string[] {
  return [...text.matchAll(importSpec)].flatMap(match => {
    const spec = (match[1] ?? match[2] ?? match[3]).replace(/\?.*$/u, "");
    const from = spec.startsWith("@/") ? join(root, "src", spec.slice(2))
      : spec.startsWith(".") ? resolve(root, dirname(file), spec) : null;
    const found = from && extensions.map(ext => from + ext).find(path => existsSync(path) && statSync(path).isFile());
    return found ? [relative(root, found).split("\\").join("/")] : [];
  });
}

/** Src test files that carry the guard in their own text or in any local module they import, at any depth. */
function guarded(root: string): string[] {
  const texts = new Map<string, string>();
  const read = (file: string) => {
    if (!texts.has(file)) texts.set(file, readFileSync(resolve(root, file), "utf8"));
    return texts.get(file) as string;
  };
  const reachesGuard = (file: string) => {
    const seen = new Set([file]);
    const pending = [file];
    while (pending.length) {
      const next = pending.pop() as string;
      if (!moduleFile.test(next)) continue;
      const text = read(next);
      if (text.includes(guardText)) return true;
      for (const dep of localImports(root, next, text)) {
        if (!seen.has(dep)) { seen.add(dep); pending.push(dep); }
      }
    }
    return false;
  };
  return readdirSync(resolve(root, "src"), { recursive: true, encoding: "utf8" })
    .map(entry => `src/${entry.split("\\").join("/")}`)
    .filter(file => testFile.test(file) && !file.includes("node_modules/"))
    .filter(reachesGuard)
    .sort();
}

describe("mandatory live-database suites that CI does not run", () => {
  it("lists exactly the src test files that reach the mandatory guard", () => {
    const root = process.cwd();
    expect(listed(root)).toEqual(guarded(root));
  });

  it("lists each file once, sorted, with no duplicates", () => {
    const files = listed(process.cwd());
    expect(new Set(files).size).toBe(files.length);
    expect(files).toEqual([...files].sort());
  });

  it("finds a suite that reaches the guard only through an imported helper, at any depth", () => {
    const dir = mkdtempSync(join(tmpdir(), "live-db-guard-"));
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    try {
      write("src/test/live-guard.ts", `export function requireDb() { throw new Error("${guardText}: refusing"); }\n`);
      write("src/test/live-wrapper.ts", 'export { requireDb } from "./live-guard";\n');
      write("src/a/literal.test.ts", `throw new Error("${guardText}");\n`);
      write("src/a/relative.test.ts", 'import { requireDb } from "../test/live-guard";\nrequireDb();\n');
      write("src/a/alias.test.tsx", 'import "@/test/live-guard";\n');
      write("src/b/deep.test.ts", 'import { requireDb } from "@/test/live-wrapper";\nrequireDb();\n');
      write("src/b/pure.test.ts", 'import { x } from "./x";\n');
      write("src/b/x.ts", "export const x = 1;\n");
      expect(guarded(dir)).toEqual(["src/a/alias.test.tsx", "src/a/literal.test.ts", "src/a/relative.test.ts", "src/b/deep.test.ts"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

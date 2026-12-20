// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIVE_DB_LIST, liveDbSuites, reaches } from "../../../scripts/ci/select-tests.mjs";

// Built in two parts so that this file never contains the guard text it searches for.
const guardText = ["MANDATORY", "live-DB suite"].join(" ");
const testFile = /\.test\.(?:ts|tsx)$/u;

/**
 * Src test files that carry the guard in their own text or in any local module they import, at any depth.
 * The import scan is the CI selector's own (scripts/ci/select-tests.mjs), so this contract and the selector's
 * tests follow the same module forms. Files are listed from the tree here; the selector's tests list tracked files.
 */
function guarded(root: string): string[] {
  return readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .map(entry => `src/${entry.split("\\").join("/")}`)
    .filter(file => testFile.test(file) && !file.includes("node_modules/"))
    .filter(file => reaches(root, file, text => text.includes(guardText)))
    .sort();
}

describe("mandatory live-database suites that CI does not run", () => {
  it("keeps the list file, which the selector reads as empty when it is missing", () => {
    expect(existsSync(join(process.cwd(), LIVE_DB_LIST)), `${LIVE_DB_LIST} is missing`).toBe(true);
  });

  it("lists exactly the src test files that reach the mandatory guard", () => {
    const root = process.cwd();
    expect(liveDbSuites(root)).toEqual(guarded(root));
  });

  it("lists each file once, sorted, with no duplicates", () => {
    const files = liveDbSuites(process.cwd());
    expect(new Set(files).size).toBe(files.length);
    expect(files).toEqual([...files].sort());
  });

  it("finds a suite that reaches the guard only through an imported helper, at any depth, in any module form", () => {
    const dir = mkdtempSync(join(tmpdir(), "live-db-guard-"));
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    const reached: Record<string, string> = {
      "src/a/literal.test.ts": `throw new Error("${guardText}");\n`,
      "src/a/relative.test.ts": 'import { requireDb } from "../test/live-guard";\nrequireDb();\n',
      "src/a/alias.test.tsx": 'import "@/test/live-guard";\n',
      "src/b/deep.test.ts": 'import { requireDb } from "@/test/live-wrapper";\nrequireDb();\n',
      // Each of these reaches the guard only through one newer module form.
      "src/c/mock.test.ts": 'vi.mock("../test/live-guard");\n',
      "src/c/do-mock.test.ts": "vi.doMock('@/test/live-wrapper', () => ({}));\n",
      "src/c/actual.test.ts": 'await vi.importActual<\n  typeof import("vitest")\n>("../test/live-guard");\n',
      "src/c/actual-generic.test.ts": 'await vi.importActual<Record<string, Map<string, number>>>("../test/live-guard");\n',
      "src/c/import-mock.test.ts": 'await vi.importMock("@/test/live-guard");\n',
      "src/c/bare-actual.test.ts": 'vi.mock("vitest", async importActual => importActual("../test/live-guard"));\n',
      "src/c/template-dynamic.test.ts": "await import(`../test/live-guard`);\n",
      "src/c/template-require.test.ts": "require(`@/test/live-wrapper`);\n",
      "src/c/template-static.test.ts": "import { requireDb } from `../test/live-guard`;\n",
      "src/c/template-mock.test.ts": "vi.mock(`../test/live-guard`);\n",
      "src/c/comment-import.test.ts": 'await import(/* @vite-ignore */ "../test/live-guard");\n',
      "src/c/line-comment-mock.test.ts": "vi.doMock( // the real module\n  '../test/live-guard');\n",
      "src/c/optional-mock.test.ts": 'vi?.mock("../test/live-guard");\n',
      "src/c/plain-require.test.ts": 'require("@/test/live-wrapper");\n',
    };
    const unreached: Record<string, string> = {
      "src/b/pure.test.ts": 'import { x } from "./x";\n',
      "src/b/x.ts": "export const x = 1;\n",
      // An expression template names no module the scan can resolve: never counted, so the list never grows by guess.
      "src/d/expression.test.ts": "const name = 'live-guard';\nawait import(`../test/${name}`);\n",
      "src/d/not-a-module.test.ts":
        'const s = "../test/live-guard"; x.require("../test/live-guard"); myimportActual("../test/live-guard");\n',
    };
    try {
      write("src/test/live-guard.ts", `export function requireDb() { throw new Error("${guardText}: refusing"); }\n`);
      write("src/test/live-wrapper.ts", 'export { requireDb } from "./live-guard";\n');
      for (const [path, text] of Object.entries({ ...reached, ...unreached })) write(path, text);
      expect(guarded(dir)).toEqual(Object.keys(reached).sort());
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

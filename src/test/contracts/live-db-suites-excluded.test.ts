// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const listPath = "scripts/ci/live-db-suites.txt";
// Built in two parts so that this file never contains the guard text it searches for.
const guardText = ["MANDATORY", "live-DB suite"].join(" ");
const testFile = /\.test\.(?:ts|tsx)$/u;

function listed(): string[] {
  return readFileSync(resolve(root, listPath), "utf8").split("\n")
    .map(line => line.trim()).filter(line => line && !line.startsWith("#"));
}

function guarded(): string[] {
  return readdirSync(resolve(root, "src"), { recursive: true, encoding: "utf8" })
    .map(entry => `src/${entry.split("\\").join("/")}`)
    .filter(file => testFile.test(file) && !file.includes("node_modules/"))
    .filter(file => readFileSync(resolve(root, file), "utf8").includes(guardText))
    .sort();
}

describe("mandatory live-database suites that CI does not run", () => {
  it("lists exactly the src test files that carry the mandatory guard", () => {
    expect(listed()).toEqual(guarded());
  });

  it("lists each file once, sorted, with no duplicates", () => {
    const files = listed();
    expect(new Set(files).size).toBe(files.length);
    expect(files).toEqual([...files].sort());
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const TEMPLATES = [".env.example", ".env.local.example"];

/** Set by the host, the framework or the test runner, or an older name for a listed setting. */
const NOT_SETTINGS = new Set([
  "CI", "FAIL_ON_SKIPPED_TESTS", "HOME", "NEXT_RUNTIME", "NODE_ENV", "PILOT_STOCK_CURSOR_SECRET", "PLAYWRIGHT_BASE_URL",
  "RAILWAY_GIT_COMMIT_SHA", "TERROIR_RELEASE_SHA", "VERCEL_GIT_COMMIT_SHA",
]);

const settingLines = (file: string) => readFileSync(join(ROOT, file), "utf8").split("\n")
  .filter((line) => line.trim() !== "" && !line.startsWith("#"));

/** Names alone, so a value that slipped in never reaches the test log. */
const settingNames = (file: string) => settingLines(file).map((line) => line.split("=")[0]);

function appFiles(): string[] {
  const code = (name: string) => /\.tsx?$/.test(name) && !/\.(test|test-helper|d)\.tsx?$/.test(name);
  const source = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })
    .filter((name) => code(name) && !name.startsWith("test/")).map((name) => join("src", name));
  return [...source, ...readdirSync(ROOT).filter(code)];
}

describe("environment templates", () => {
  it.each(TEMPLATES)("%s holds setting names only, never a value", (file) => {
    expect(settingLines(file).filter((line) => !/^[A-Z][A-Z0-9_]*=$/.test(line)).map((line) => line.split("=")[0])).toEqual([]);
  });

  it("keeps both templates the same", () => {
    expect(settingNames(TEMPLATES[1])).toEqual(settingNames(TEMPLATES[0]));
  });

  it("lists every setting the app reads", () => {
    const read = new Set<string>();
    for (const file of appFiles()) {
      for (const match of readFileSync(join(ROOT, file), "utf8").matchAll(/\benv(?:\??\.|\[["'])([A-Z][A-Z0-9_]+)/g)) read.add(match[1]);
    }
    expect(read.size).toBeGreaterThan(20);
    const listed = new Set(settingNames(TEMPLATES[0]));
    expect([...read].filter((name) => !listed.has(name) && !NOT_SETTINGS.has(name)).sort()).toEqual([]);
  });
});

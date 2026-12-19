import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The turn loop holds the same line as the role code one folder up: it imports
 * zod, its own folder, the agent domain's proposal, port and role modules, and
 * the three canonical contracts (context, model port, tool registry), nothing
 * else. Never a tool implementation or the tools index: tools reach a turn only
 * through the registry it is given. It cannot reach a Supabase client, an adapter, `fetch` or the
 * environment, so the only write it can make is through the writer it is given.
 */
const DIR = join(process.cwd(), "src/domains/agents/conversation");
const sources = readdirSync(DIR).filter((name) => name.endsWith(".ts") && !name.includes(".test"));
const PARENT = new Set(["../ports", "../proposal", "../receiving-role", "../context/contract", "../model/port", "../tools/contract"]);

describe("conversation boundary", () => {
  it("covers the turn loop", () => {
    expect(sources).toEqual(expect.arrayContaining(["run-turn.ts", "propose-step.ts", "ports.ts", "ids.ts", "index.ts"]));
  });

  it.each(sources)("%s imports only zod, its folder and the agent role modules", (name) => {
    const text = readFileSync(join(DIR, name), "utf8");
    const specifiers = [...text.matchAll(/(?:import|export)[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)]
      .map((match) => match[1] ?? match[2]);
    for (const specifier of specifiers) expect(specifier === "zod" || specifier.startsWith("./") || PARENT.has(specifier)).toBe(true);
    expect(text).not.toMatch(/\bfetch\(|process\.env|createClient|service_role/);
  });
});

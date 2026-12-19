import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Tool code stays free of the database: it imports zod and its own folder,
 * nothing else. Data arrives through the ports in `ports.ts`; adapters live in
 * `src/adapters/agents/tools/`.
 */
const DIR = join(process.cwd(), "src/domains/agents/tools");
const sources = readdirSync(DIR).filter((name) => name.endsWith(".ts") && !name.includes(".test"));

describe("agent tool boundary", () => {
  it("covers the tool code", () => {
    expect(sources).toEqual(expect.arrayContaining(["contract.ts", "context.ts", "registry.ts", "ports.ts", "index.ts"]));
  });

  it.each(sources)("%s imports only zod and its own folder", (name) => {
    const text = readFileSync(join(DIR, name), "utf8");
    const specifiers = [...text.matchAll(/(?:import|export)[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)]
      .map((match) => match[1] ?? match[2]);
    for (const specifier of specifiers) expect(specifier === "zod" || specifier.startsWith("./")).toBe(true);
    expect(text).not.toMatch(/\bfetch\(|process\.env|createClient|service_role|supabase/i);
  });
});

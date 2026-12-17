import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Proposal-only access for AI code, held at the source: role code in this
 * domain imports zod and its own folder, nothing else. It cannot import a
 * Supabase client, an adapter, the server helpers or `fetch` wrappers, so the
 * only capability it holds is the `ProposalWriter` it is handed.
 */
const DIR = join(process.cwd(), "src/domains/agents");
const sources = readdirSync(DIR).filter((name) => name.endsWith(".ts") && !name.includes(".test"));

describe("agent role boundary", () => {
  it("covers the role code", () => {
    expect(sources).toEqual(expect.arrayContaining(["receiving-role.ts", "ports.ts", "proposal.ts", "index.ts"]));
  });

  it.each(sources)("%s imports only zod and its own folder", (name) => {
    const text = readFileSync(join(DIR, name), "utf8");
    const specifiers = [...text.matchAll(/(?:import|export)[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)]
      .map((match) => match[1] ?? match[2]);
    for (const specifier of specifiers) expect(specifier === "zod" || specifier.startsWith("./")).toBe(true);
    expect(text).not.toMatch(/\bfetch\(|process\.env|createClient|service_role/);
  });
});

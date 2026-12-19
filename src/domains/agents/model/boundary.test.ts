import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The context builder and the model port stay pure, like the role code next
 * to them: zod and sibling agent modules only, no client, adapter, server
 * helper, network call or environment read. The server facts are gathered in
 * `src/adapters/agents/context/`.
 */
const ROOT = join(process.cwd(), "src/domains/agents");
const sources = ["context", "model"].flatMap((folder) => readdirSync(join(ROOT, folder))
  .filter((name) => name.endsWith(".ts") && !name.includes(".test"))
  .map((name) => `${folder}/${name}`));

describe("agent context and model boundary", () => {
  it("covers the builder and the port", () => {
    expect(sources).toEqual(expect.arrayContaining(["context/build.ts", "context/contract.ts", "model/port.ts", "model/scripted.ts"]));
  });

  it.each(sources)("%s imports only zod and agent modules", (name) => {
    const text = readFileSync(join(ROOT, name), "utf8");
    const specifiers = [...text.matchAll(/(?:import|export)[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)]
      .map((match) => match[1] ?? match[2]);
    for (const specifier of specifiers) {
      expect(specifier === "zod" || specifier.startsWith("./") || /^\.\.\/(context|model)\//.test(specifier)).toBe(true);
    }
    expect(text).not.toMatch(/\bfetch\(|process\.env|createClient|service_role|Date\.now|Math\.random|randomUUID/);
  });
});

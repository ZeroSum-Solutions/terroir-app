import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vitest";

const repoRoot = path.resolve(__dirname, "../../..");
const RUNBOOKS = "docs/runbooks";
const FILES = [
  "README.md",
  "AGENTS.md",
  "DESIGN.md",
  ...readdirSync(path.join(repoRoot, RUNBOOKS))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `${RUNBOOKS}/${name}`),
];

/** The prose of a page: fenced blocks and inline code hold examples, not links. */
function prose(markdown: string): string {
  return markdown.replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?^ {0,3}\1[^\n]*$/gm, "").replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, "code");
}

/** Every link or image target on a page: inline `[a](b)`, with up to two levels of brackets in b, and reference `[a]: b`. */
function linkTargets(markdown: string): string[] {
  const text = prose(markdown);
  const inline = [...text.matchAll(/\]\(\s*(?:<([^>\n]+)>|((?:\((?:\([^\s()]*\)|[^\s()])*\)|[^\s()])+))/g)];
  const reference = [...text.matchAll(/^ {0,3}\[[^\]\n]+\]:\s*(?:<([^>\n]+)>|(\S+))/gm)];
  return [...inline, ...reference].map((match) => match[1] ?? match[2]);
}

/** Targets that name a file of this repository but reach none. Web addresses and in-page anchors are not checked. */
function brokenLinks(file: string, markdown: string): string[] {
  return linkTargets(markdown).filter((target) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) return false;
    const [name] = target.split(/[?#]/);
    const base = name.startsWith("/") ? repoRoot : path.join(repoRoot, path.dirname(file));
    const full = path.join(base, decodeURIComponent(name));
    return !(full === repoRoot || full.startsWith(repoRoot + path.sep)) || !existsSync(full);
  });
}

describe("documentation links", () => {
  test.each(FILES)("%s links only to files that exist", (file) => {
    expect(brokenLinks(file, readFileSync(path.join(repoRoot, file), "utf8"))).toEqual([]);
  });

  test("a missing target is found in every link form, and examples are not links", () => {
    const page = [
      "[gone](no-such-file.md#part) and ![gone](<no such image.png>) and [here](local-stack.md#top)",
      "[web](https://example.test/x.md) [anchor](#limits) `[code](in-code.md)`",
      "[route](../../src/app/(app)/no-such-page.tsx) and [folder](../../src/app/(app))",
      "[nested](local-stack.md(foo(bar)).md) and ``a ``` b`` [between](between-spans.md) ``c ``` d``",
      "[ref]: missing-reference.md",
      "```",
      "[fenced](in-a-fence.md)",
      "```",
      "[outside](../../../elsewhere.md)",
    ].join("\n");

    expect(brokenLinks(`${RUNBOOKS}/page.md`, page)).toEqual([
      "no-such-file.md#part", "no such image.png", "../../src/app/(app)/no-such-page.tsx", "local-stack.md(foo(bar)).md", "between-spans.md", "../../../elsewhere.md", "missing-reference.md",
    ]);
  });
});

describe("local setup guide safety rules", () => {
  const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8");
  const guide = read(`${RUNBOOKS}/local-stack.md`).replace(/\n> ?/g, " ").replace(/\s+/g, " ");

  test("a refusal that suggests --recreate is not permission to delete the shared stack", () => {
    // The script's own text suggests it; when that changes, look at the guide's exception again.
    expect(read("scripts/db/bootstrap.mjs")).toContain("Rerun with --recreate");
    expect(guide).toContain("a refusal that suggests `--recreate` is not permission to reset");
    expect(guide).toContain("Do not recreate while the ownership check fails or its cause is unknown");
  });

  test("hosted projects are off limits", () => {
    expect(guide).toMatch(/Never link the Supabase CLI to a hosted project .*never run a hosted `db push`, and never write to a hosted database/);
  });
});

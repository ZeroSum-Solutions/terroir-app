import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { PROPOSAL_KINDS } from "@/domains/agents/proposal";

import {
  checkProposalColumn, compare, discoverHandlers, discoverServerActionFiles, namesKind, parseActionMap, proposingRoutes,
} from "./agent-action-map.helpers";

const REAL = process.cwd();
const markdown = readFileSync(path.join(REAL, "docs/agent/action-map.md"), "utf8");

describe("pilot action map (real tree)", () => {
  it("has one row per write handler, no row without a handler and a yes or no on every row", () => {
    const parsed = parseActionMap(markdown);
    expect(parsed.problems).toEqual([]);
    expect(parsed.rows.length).toBeGreaterThan(0);
    expect(compare(discoverHandlers(REAL), parsed.rows)).toEqual([]);
  });

  it("ties the yes column to the routes that create a proposal and the header to the rows", () => {
    const { rows, claimed } = parseActionMap(markdown);
    expect(proposingRoutes(REAL).length).toBeGreaterThan(0);
    expect(checkProposalColumn(REAL, rows, claimed, PROPOSAL_KINDS)).toEqual([]);
  });
});

// Probes live in a directory with the same layout, created and removed by the suite.
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
function probeRoot(files: Record<string, string> = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), "zz-probe-"));
  roots.push(root);
  mkdirSync(path.join(root, "src/app/api"), { recursive: true });
  for (const [file, text] of Object.entries({ "src/app/api/pilot/zz-probe-ok/route.ts": "export async function GET() {}\n", ...files })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

const HEAD = "| Action | Handler file | Method | Assistant can propose | Note |\n| --- | --- | --- | --- | --- |\n";
const doc = (rows: string[], header = "") => `# T\n\n${header}\n## Write actions\n\n${HEAD}${rows.join("\n")}\n`;
const row = (file: string, method: string, yes = "no", note = "") => `| A | \`${file}\` | ${method} | ${yes} | ${note} |`;
const parse = (md: string) => parseActionMap(md).rows;

describe("action map checks fail when a rule is broken", () => {
  const route = "src/app/api/pilot/zz-probe-del/route.ts";
  const oneLine = 'import { a } from "x";export async function DELETE(){return a;}\n';

  it("fails for a write route with no row, even in the one-line export form", () => {
    const root = probeRoot({ [route]: oneLine });
    expect(compare(discoverHandlers(root), parse(doc([])))).toEqual([`write handler has no row: DELETE ${route}`]);
    expect(compare(discoverHandlers(root), parse(doc([row(route, "DELETE")])))).toEqual([]);
  });

  it("does not list a GET-only route and ignores routes outside /api/pilot/", () => {
    const root = probeRoot({ "src/app/api/other/route.ts": oneLine });
    expect(discoverHandlers(root)).toEqual([]);
  });

  it("fails for a row that names a handler that does not exist", () => {
    const root = probeRoot({ [route]: oneLine });
    const rows = parse(doc([row(route, "DELETE"), row("src/app/api/pilot/zz-probe-none/route.ts", "POST")]));
    expect(compare(discoverHandlers(root), rows).join()).toContain("does not exist");
    expect(compare(discoverHandlers(root), parse(doc([row(route, "POST")]))).join()).toContain("does not exist");
  });

  it("fails for a row with no yes or no", () => {
    const root = probeRoot({ [route]: oneLine });
    for (const value of ["", "maybe"]) {
      expect(compare(discoverHandlers(root), parse(doc([row(route, "DELETE", value)]))).join()).toContain("lacks a yes/no");
    }
  });

  const forms: [string, string][] = [
    ["a.ts", '"use server";\nexport async function save() {}\n'],
    ["b.js", "'use server'\nexport default async function () {}\n"],
    ["c.mjs", '"use server";\nexport const { go } = { go: async () => {} };\n'],
    ["d.tsx", 'export default function P() {\n  const o = { async save() {\n    "use server";\n  } };\n  return null;\n}\n'],
    ["e.jsx", "export const x = `use server`;\n"],
  ];
  it.each(forms)("fails for a server-action file with no row (%s)", (name, text) => {
    const file = `src/app/pilot/zz-probe-x/${name}`;
    const root = probeRoot({ [file]: text });
    expect(discoverServerActionFiles(root)).toEqual([{ file, method: "server action" }]);
    expect(compare(discoverHandlers(root), parse(doc([]))).join()).toContain(`server action ${file}`);
    expect(compare(discoverHandlers(root), parse(doc([row(file, "server action")])))).toEqual([]);
    expect(compare(discoverHandlers(root), parse(doc([row(file, "server action"), row(file, "server action")]))).join()).toContain("duplicate");
  });

  it("skips test files and __tests__ directories and files without the text", () => {
    const root = probeRoot({
      "src/app/pilot/zz-probe-x/a.test.ts": '"use server"',
      "src/app/pilot/zz-probe-x/b.spec.tsx": '"use server"',
      "src/app/pilot/zz-probe-x/__tests__/c.ts": '"use server"',
      "src/app/pilot/zz-probe-x/plain.ts": "export async function save() {}\n",
    });
    expect(discoverServerActionFiles(root)).toEqual([]);
  });

  it("does not count a row inside an HTML comment, single or multi-line", () => {
    const hidden = [`<!-- ${row(route, "DELETE")} -->`, `<!--\n${row(route, "POST")}\n-->`];
    const md = doc(hidden);
    expect(parse(md)).toEqual([]);
    const root = probeRoot({ [route]: oneLine });
    expect(compare(discoverHandlers(root), parse(md))).toEqual([`write handler has no row: DELETE ${route}`]);
  });

  it("does not count a row inside a fenced block, and ignores a later table", () => {
    const fenced = `# T\n\n## Write actions\n\n${HEAD}\`\`\`\n${row(route, "DELETE")}\n\`\`\`\n${row("src/a/route.ts", "POST")}\n\n## Later\n\n${HEAD}${row("src/b/route.ts", "POST")}\n`;
    expect(parse(fenced).map((r) => r.file)).toEqual(["src/a/route.ts"]);
    const tilde = doc(["~~~", row(route, "DELETE"), "~~~"]);
    expect(parse(tilde)).toEqual([]);
    expect(parseActionMap(doc([row(route, "DELETE")]).replace("## Write actions", "## Other")).problems.join()).toContain("Write actions");
  });

  const agentFile = "src/app/api/pilot/agent/zz-probe-p/route.ts";
  const proposer = 'import { createProposalOnlyWriter } from "x";\nexport async function POST(){ return createProposalOnlyWriter(); }\n';
  const kind = PROPOSAL_KINDS[0];
  const check = (root: string, rows: string[], x: number, n: number) =>
    checkProposalColumn(root, parse(doc(rows)), { x, n }, [kind]);

  it("passes a yes row on a proposing agent route with a header that matches", () => {
    const root = probeRoot({ [agentFile]: proposer });
    expect(check(root, [row(agentFile, "POST", "yes", kind)], 1, 1)).toEqual([]);
  });

  it("fails a yes row on a route that does not create a proposal", () => {
    const other = "src/app/api/pilot/zz-probe-q/route.ts";
    const root = probeRoot({ [agentFile]: proposer, [other]: oneLine.replace("DELETE", "POST") });
    const rows = [row(agentFile, "POST", "yes", kind), row(other, "POST", "yes", kind)];
    expect(check(root, rows, 2, 2).join()).toContain("marked yes but does not create a proposal");
  });

  it("fails a yes row outside the agent directory, a proposing route marked no and a yes row with no kind", () => {
    const other = "src/app/api/pilot/zz-probe-q/route.ts";
    const root = probeRoot({ [agentFile]: proposer, [other]: oneLine.replace("DELETE", "POST") });
    expect(check(root, [row(agentFile, "POST", "yes", kind), row(other, "POST", "yes", kind)], 2, 2).join()).toContain("is not an agent route");
    expect(check(root, [row(agentFile, "POST", "no"), row(other, "POST", "no")], 0, 2).join()).toContain("is not marked yes");
    expect(check(root, [row(agentFile, "POST", "yes", "none")], 1, 1).join()).toContain("names no proposal kind");
  });

  it("fails when a yes row is on an agent route that does not propose", () => {
    const quiet = "src/app/api/pilot/agent/zz-probe-r/route.ts";
    const root = probeRoot({ [quiet]: oneLine.replace("DELETE", "POST") });
    expect(check(root, [row(quiet, "POST", "yes", kind)], 1, 1).join()).toContain("does not create a proposal");
  });

  it("fails when the header count is wrong", () => {
    const root = probeRoot({ [agentFile]: proposer });
    const rows = [row(agentFile, "POST", "yes", kind)];
    expect(check(root, rows, 2, 1).join()).toContain("header says 2 of 1");
    expect(check(root, rows, 1, 5).join()).toContain("header says 1 of 5");
    expect(parseActionMap(doc(rows, "Assistant can propose: 1 of 1 write actions.")).claimed).toEqual({ x: 1, n: 1 });
    expect(parseActionMap(doc(rows, "<!-- Assistant can propose: 1 of 1 -->")).problems.join()).toContain("header");
  });

  const rootRoute = "export async function POST() { return new Response(null, { status: 204 }); }\n";

  it("lists a write route at /api/pilot itself and in a route group", () => {
    const plain = probeRoot({ "src/app/api/pilot/route.ts": rootRoute });
    expect(discoverHandlers(plain)).toContainEqual({ file: "src/app/api/pilot/route.ts", method: "POST" });
    const grouped = probeRoot({ "src/app/api/pilot/(zz-probe-g)/route.ts": rootRoute });
    expect(discoverHandlers(grouped)).toContainEqual({ file: "src/app/api/pilot/(zz-probe-g)/route.ts", method: "POST" });
  });

  it("does not count a row after a four-backtick fence holding three-backtick lines", () => {
    const body = ["````", "```", row(route, "POST"), "```", "````"];
    const md = `## Write actions\n\n${HEAD}${row("src/a/route.ts", "POST")}\n${body.join("\n")}\n`;
    expect(parse(md).map((r) => r.file)).toEqual(["src/a/route.ts"]);
    const unclosed = `## Write actions\n\n${HEAD}${row("src/a/route.ts", "POST")}\n\`\`\`\n${row(route, "POST")}\n`;
    expect(parse(unclosed).map((r) => r.file)).toEqual(["src/a/route.ts"]);
    const info = `## Write actions\n\n${HEAD}${row("src/a/route.ts", "POST")}\n\`\`\`\n\`\`\`js\n${row(route, "POST")}\n\`\`\`\n`;
    expect(parse(info).map((r) => r.file)).toEqual(["src/a/route.ts"]);
  });

  it("hides everything after a comment that never closes", () => {
    expect(parse(`## Write actions\n\n<!--\n\n${HEAD}${row("src/a/route.ts", "POST")}\n`)).toEqual([]);
    expect(parse(`## Write actions\n\nx <!-- y\n\n${HEAD}${row("src/a/route.ts", "POST")}\n`)).toEqual([]);
  });

  it("does not read an indented code block above the visible table", () => {
    const md = `## Write actions\n\n    ${HEAD.split("\n").join("\n    ")}\n    ${row("src/hidden/route.ts", "POST")}\n\n${HEAD}${row("src/a/route.ts", "POST")}\n`;
    expect(parse(md).map((r) => r.file)).toEqual(["src/a/route.ts"]);
  });

  it("keeps an escaped pipe inside its cell", () => {
    const md = `## Write actions\n\n${HEAD}| A \\| B | \`src/a/route.ts\` | POST | no | n |\n`;
    expect(parse(md).map((r) => [r.action, r.file])).toEqual([["A | B", "src/a/route.ts"]]);
  });

  it("fails when a symbolic link sits under src/app/pilot", () => {
    const root = probeRoot({ "src/app/pilot/zz-probe-x/real.ts": "export {};\n" });
    symlinkSync(path.join(root, "src/app/pilot/zz-probe-x/real.ts"), path.join(root, "src/app/pilot/zz-probe-x/link.ts"));
    expect(() => discoverServerActionFiles(root)).toThrow(/symbolic link/);
  });

  describe("proposal column is decided per method", () => {
    const mixed = `${proposer}export async function DELETE(){ return new Response(null); }\n`;
    const rowsFor = (...ys: string[]) => [row(agentFile, "POST", ys[0], kind), row(agentFile, "DELETE", ys[1], kind)];

    it("accepts POST yes with DELETE no in one file", () => {
      const root = probeRoot({ [agentFile]: mixed });
      expect(proposingRoutes(root)).toEqual([`POST ${agentFile}`]);
      expect(check(root, rowsFor("yes", "no"), 1, 2)).toEqual([]);
    });

    it("fails a yes row on the non-proposing method of a file that also proposes", () => {
      const root = probeRoot({ [agentFile]: mixed });
      expect(check(root, rowsFor("yes", "yes"), 2, 2)).not.toEqual([]);
    });

    it("sees the other writer transport and a helper that holds the transport", () => {
      const viaWriter = 'import { createProposalWriter } from "@/adapters/agents/proposal-rpc";\nexport async function POST(){ return createProposalWriter({} as never); }\n';
      const root = probeRoot({ [agentFile]: viaWriter });
      expect(check(root, [row(agentFile, "POST", "no")], 0, 1)).not.toEqual([]);
      const helper = 'import { createProposalOnlyWriter } from "x";\nfunction go(){ return createProposalOnlyWriter(); }\nexport const POST = async () => go();\nexport const DELETE = async () => new Response(null);\n';
      expect(proposingRoutes(probeRoot({ [agentFile]: helper }))).toEqual([`POST ${agentFile}`]);
      const viaModule = 'import { go } from "./go";\nexport async function POST(){ return go(); }\n';
      const files = { [agentFile]: viaModule, "src/app/api/pilot/agent/zz-probe-p/go.ts": 'export const go = () => createProposalOnlyWriter();\n' };
      expect(proposingRoutes(probeRoot(files))).toEqual([`POST ${agentFile}`]);
    });

    it("fails closed on a re-exported method in a file that holds a transport", () => {
      const reexport = 'import { createProposalOnlyWriter } from "x";\nexport { POST } from "./h";\nvoid createProposalOnlyWriter;\n';
      expect(proposingRoutes(probeRoot({ [agentFile]: reexport }))).toEqual([`POST ${agentFile}`]);
    });

    it("matches a kind as a whole token", () => {
      expect(namesKind("kind `receive.commit_prepared_cost`", "receive.commit")).toBe(false);
      expect(namesKind("kind `receive.commit_prepared_cost`", "receive.commit_prepared_cost")).toBe(true);
      expect(namesKind("kinds receive.commit, x", "receive.commit")).toBe(true);
    });
  });
});

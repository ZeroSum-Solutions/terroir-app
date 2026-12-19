import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { PROPOSAL_KINDS } from "@/domains/agents/proposal";

import { compare, discoverHandlers, discoverRouteHandlers, discoverServerActions, exportedNames, parseActionMap, type Handler } from "./discover";

const markdown = readFileSync(path.join(process.cwd(), "docs/agent/action-map.md"), "utf8");

describe("pilot action map", () => {
  it("lists every write handler, names only real handlers and marks each yes or no", () => {
    const handlers = discoverHandlers();
    const parsed = parseActionMap(markdown);
    expect(parsed.problems).toEqual([]);
    expect(handlers.length).toBeGreaterThan(0);
    expect(compare(handlers, parsed.rows)).toEqual([]);
  });

  it("states the count in the header", () => {
    const { rows, claimed } = parseActionMap(markdown);
    expect(claimed).toEqual({ x: rows.filter((r) => r.proposal === "yes").length, n: rows.length });
  });

  it("marks yes only for the receiving route that PROPOSAL_KINDS names", () => {
    const yes = parseActionMap(markdown).rows.filter((x) => x.proposal === "yes").map((x) => `${x.method} ${x.file}`);
    expect(PROPOSAL_KINDS).toEqual(["receive.commit", "receive.commit_prepared_cost"]);
    expect(yes).toEqual(["POST src/app/api/pilot/receiving/route.ts"]);
    expect(discoverRouteHandlers().some((h) => h.file.startsWith("src/app/api/pilot/agent/"))).toBe(true);
  });
});

describe("action map checks catch drift", () => {
  const handlers: Handler[] = [{ file: "src/app/api/pilot/a/route.ts", method: "POST" }];
  const row = { action: "A", file: "src/app/api/pilot/a/route.ts", method: "POST", proposal: "no", line: 1 };

  it("fails when a handler has no row", () => {
    expect(compare(handlers, [])).toEqual(["write handler has no row: POST src/app/api/pilot/a/route.ts"]);
  });
  it("fails when a row names a missing handler", () => {
    expect(compare(handlers, [row, { ...row, file: "src/app/api/pilot/b/route.ts" }]).join()).toContain("does not exist");
  });
  it("fails when the yes/no value is missing or invalid", () => {
    expect(compare(handlers, [{ ...row, proposal: "" }]).join()).toContain("lacks a yes/no");
    expect(compare(handlers, [{ ...row, proposal: "maybe" }]).join()).toContain("lacks a yes/no");
  });
  it("reads export forms", () => {
    expect(exportedNames("export async function POST(){}\nexport const DELETE = 1;\nexport { x as PUT, GET }")).toEqual(["POST", "DELETE", "PUT", "GET"]);
  });
});

describe("discovery finds handlers in every export form", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "action-map-"));
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
    writeFileSync(path.join(tmp, file), text);
  };
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it("finds a method export that does not start a line", () => {
    const oneLine = 'import { a } from "x";export async function DELETE(){return a;}\n';
    expect(exportedNames(oneLine, "route.ts")).toContain("DELETE");
    put("src/app/api/pilot/probe/route.ts", oneLine);
    expect(compare(discoverHandlers(tmp), [])).toContain("write handler has no row: DELETE src/app/api/pilot/probe/route.ts");
  });
  it("finds methods exported by list, alias and re-export", () => {
    expect(exportedNames('const h=1;export { h as PUT };export { PATCH } from "./x";export const POST = h;')).toEqual(["PUT", "PATCH", "POST"]);
  });
  it("finds a default-exported server action", () => {
    put("src/app/pilot/probe/actions.ts", '"use server";\n\nexport default async function saveProbe(): Promise<void> {}\n');
    expect(compare(discoverHandlers(tmp), []).join("\n")).toContain("action:default src/app/pilot/probe/actions.ts");
  });
  it("finds a use-server directive inside a function body", () => {
    put("src/app/pilot/inline/page.tsx", 'export default function Page() {\n  async function save() {\n    "use server";\n  }\n  return null;\n}\n');
    expect(discoverServerActions(tmp).map((h) => h.method)).toContain("action:save");
  });
  it("ignores a module without the directive", () => {
    put("src/app/pilot/plain/helpers.ts", "export async function save() {}\n");
    expect(discoverServerActions(tmp).some((h) => h.file.includes("plain"))).toBe(false);
  });
});

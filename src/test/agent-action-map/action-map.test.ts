import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { compare, discoverHandlers, discoverRouteHandlers, exportedNames, parseActionMap, type Handler } from "./discover";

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

  it("only marks yes where an agent route exists", () => {
    for (const r of parseActionMap(markdown).rows.filter((x) => x.proposal === "yes")) {
      expect(r.file.startsWith("src/app/api/pilot/")).toBe(true);
    }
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

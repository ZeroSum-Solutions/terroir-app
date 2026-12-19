import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  coverageFailures, discoverTransportFiles, discoverWriteFiles, routeMethodFailures, unsupportedRouterRoots,
} from "./agent-action-map.helpers";
import { probeRoots, rowFor } from "./agent-action-map.probe";
import type { ActionRow, OutsideEntry } from "./agent-action-map.data";

// Every probe lives in a temporary directory with the repo layout. No file is written inside the real src/.
const probes = probeRoots();
afterAll(probes.cleanup);
const probe = probes.make;

const POST = "export async function POST() { return new Response(null, { status: 204 }); }\n";
const GET = "export async function GET() { return new Response(null); }\n";
const unclassified = (root: string) => coverageFailures(discoverWriteFiles(root), [], []);

describe("the file walk finds write files in each probed folder shape", () => {
  const shapes = [
    "src/app/[x]/pilot/zz/route.ts",
    "src/app/[...x]/route.ts",
    "src/app/(g)/[[...x]]/route.ts",
    "src/app/@s/api/pilot/zz/route.ts",
    "src/app/zz/route.tsx",
    "src/app/zz/route.mjs",
    "src/app/zz/route.js",
    "src/app/zz/route.jsx",
  ];
  it.each(shapes)("fails for an unrowed POST route at %s", (file) => {
    expect(unclassified(probe({ [file]: POST }))).toEqual([`unclassified write file: ${file}`]);
  });

  it("classifies each write method named as a word, even in a comment of a GET-only route", () => {
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const file = `src/app/zz-${method}/route.ts`;
      expect(unclassified(probe({ [file]: `export const ${method} = async () => null;\n` }))).toEqual([`unclassified write file: ${file}`]);
    }
    const commented = "src/app/api/zz/route.ts";
    expect(unclassified(probe({ [commented]: `// no POST here\n${GET}` }))).toEqual([`unclassified write file: ${commented}`]);
  });

  it("classifies a re-export-only route file, in both re-export forms", () => {
    for (const text of ['export { GET } from "./handlers";\n', 'export * from "./handlers";\n']) {
      const file = "src/app/api/zz-re/route.ts";
      expect(unclassified(probe({ [file]: text }))).toEqual([`unclassified write file: ${file}`]);
    }
  });

  it("classifies a route file that spells a name with a unicode escape", () => {
    const file = "src/app/api/zz-esc/route.ts";
    expect(unclassified(probe({ [file]: "export const P\\u004fST = async () => null;\n" }))).toEqual([`unclassified write file: ${file}`]);
  });

  it("classifies a route file that hands over a handler through CommonJS", () => {
    for (const text of ['module.exports = require("./handlers");\n', "exports.handler = async () => null;\n"]) {
      const file = "src/app/api/zz-cjs/route.js";
      expect(unclassified(probe({ [file]: text }))).toEqual([`unclassified write file: ${file}`]);
    }
  });

  it("leaves out a GET-only route file and a write word outside a route file", () => {
    expect(discoverWriteFiles(probe({ "src/app/api/zz/route.ts": GET, "src/lib/zz.ts": "const m = 'POST';\n", "src/app/zz/routes.ts": POST }))).toEqual([]);
  });

  const forms: [string, string][] = [
    ["src/app/pilot/a/node_modules/b/x.ts", '"use server";\nexport async function save() {}\n'],
    ["src/lib/zz-action.ts", "'use server'\nexport async function save() {}\n"],
    ["src/domains/zz/inline.tsx", 'export default function P() {\n  async function save() {\n    "use server";\n  }\n  return save;\n}\n'],
    ["src/app/zz/crlf.mjs", '"use server"\r\nexport async function save() {}\r\n'],
    ["src/app/zz/tick.js", "export const x = `use server`;\n"],
  ];
  it.each(forms)("fails for an unrowed server action file at %s", (file, text) => {
    const root = probe({ [file]: text });
    expect(discoverWriteFiles(root)).toEqual([{ file, route: false, serverAction: true }]);
    expect(unclassified(root)).toEqual([`unclassified write file: ${file}`]);
  });

  it("skips test files by name and files under a __tests__ folder, but reads a node_modules folder", () => {
    const root = probe({
      "src/app/api/zz/route.test.ts": POST,
      "src/app/api/zz/a.spec.tsx": '"use server"',
      "src/lib/__tests__/c.ts": '"use server"',
      "src/app/api/__tests__/route.ts": POST,
      "src/x/node_modules/zz/route.ts": POST,
    });
    expect(discoverWriteFiles(root)).toEqual([]);
    const kept = probe({ "src/app/api/zz/node_modules/y/route.ts": POST });
    expect(unclassified(kept)).toEqual(["unclassified write file: src/app/api/zz/node_modules/y/route.ts"]);
  });

  it("throws on a symbolic link inside a node_modules folder under src", () => {
    const root = probe({ "src/x/node_modules/real.ts": "export {};\n" });
    symlinkSync(path.join(root, "src/x/node_modules/real.ts"), path.join(root, "src/x/node_modules/link.ts"));
    expect(() => discoverWriteFiles(root)).toThrow(/symbolic link/);
    expect(() => discoverTransportFiles(root)).toThrow(/symbolic link/);
  });

  it("finds a transport marker file under a node_modules folder", () => {
    const file = "src/x/node_modules/y/zz.ts";
    expect(discoverTransportFiles(probe({ [file]: "createProposalOnlyWriter();\n" }))).toEqual([file]);
  });

  it("fails when a pages router or a root-level app folder exists", () => {
    const root = probe({ "src/pages/api/zz.ts": POST });
    mkdirSync(path.join(root, "app"));
    mkdirSync(path.join(root, "pages"));
    expect(unsupportedRouterRoots(root)).toEqual(["unsupported router root: app", "unsupported router root: pages", "unsupported router root: src/pages"]);
    expect(unsupportedRouterRoots(probe())).toEqual([]);
  });

  it("fails when a Next config sets pageExtensions, which would change the route file names", () => {
    const root = probe();
    writeFileSync(path.join(root, "next.config.ts"), 'export default { pageExtensions: ["page.ts"] };\n');
    expect(unsupportedRouterRoots(root)).toEqual(["unsupported pageExtensions setting: next.config.ts"]);
  });
});

describe("rows and the outside-the-map list fail closed both ways", () => {
  const route = "src/app/api/pilot/zz/route.ts";
  const action = "src/lib/zz-action.ts";
  const files = () => discoverWriteFiles(probe({ [route]: POST, [action]: '"use server";\n' }));
  const out = (prefix: string, reason = "why") => ({ prefix, reason });

  it("passes a write file that has a row or sits under an exclusion", () => {
    expect(coverageFailures(files(), [rowFor(route, "POST"), rowFor(action, "server action")], [])).toEqual([]);
    expect(coverageFailures(files(), [rowFor(route, "POST")], [out("src/lib/")])).toEqual([]);
  });

  it("fails a stale exclusion prefix, including one that holds only read files", () => {
    const root = probe({ [route]: POST, "src/app/api/zz-read/route.ts": GET });
    const rows = [rowFor(route, "POST")];
    expect(coverageFailures(discoverWriteFiles(root), rows, [out("src/app/api/zz-none/")])).toEqual(["stale exclusion: src/app/api/zz-none/"]);
    expect(coverageFailures(discoverWriteFiles(root), rows, [out("src/app/api/zz-read/")])).toEqual(["stale exclusion: src/app/api/zz-read/"]);
  });

  it("fails a file that is both rowed and excluded", () => {
    const failures = coverageFailures(files(), [rowFor(route, "POST"), rowFor(action, "server action")], [out("src/lib/")]);
    expect(failures).toEqual([`write file both rowed and excluded: ${action}`]);
  });

  it("fails a row whose file is not a write file of the row's kind", () => {
    const root = probe({ [route]: POST, [action]: '"use server";\n' });
    const rows = [rowFor(route, "POST"), rowFor(action, "server action")];
    const read = "src/app/api/pilot/zz-probe-ok/route.ts";
    expect(coverageFailures(discoverWriteFiles(root), [...rows, rowFor(read, "POST")], [])).toEqual([`row file is not a write file: POST ${read}`]);
    expect(coverageFailures(discoverWriteFiles(root), [...rows, rowFor(route, "server action")], [])).toEqual([`row file is not a write file: server action ${route}`]);
    expect(coverageFailures(discoverWriteFiles(root), [...rows, rowFor(action, "DELETE")], [])).toEqual([`row file is not a write file: DELETE ${action}`]);
  });

  it("fails a duplicate row", () => {
    expect(coverageFailures(files(), [rowFor(route, "POST"), rowFor(route, "POST"), rowFor(action, "server action")], [])).toEqual([`duplicate row for POST ${route}`]);
  });

  it("fails a malformed, duplicate or reasonless exclusion, and a file under two exclusions", () => {
    const rows = [rowFor(route, "POST")];
    expect(coverageFailures(files(), rows, [out("src/lib")])).toContain("stale exclusion: src/lib");
    expect(coverageFailures(files(), rows, [out("lib/")]).join()).toContain("exclusion must name a file or a folder under src/: lib/");
    expect(coverageFailures(files(), rows, [out("src/lib/"), out("src/lib/")]).join()).toContain("exclusion listed twice: src/lib/");
    expect(coverageFailures(files(), rows, [out("src/lib/", " ")])).toEqual(["exclusion has no reason: src/lib/"]);
    expect(coverageFailures(files(), rows, [out("src/"), out("src/lib/")]).join()).toContain(`write file under more than one exclusion: ${action}`);
  });

  it("treats the trailing slash as a folder boundary", () => {
    const root = probe({ "src/app/api/zz-scans/x/route.ts": POST, "src/app/api/zz-scan/route.ts": POST });
    expect(coverageFailures(discoverWriteFiles(root), [], [out("src/app/api/zz-scan/")])).toEqual(["unclassified write file: src/app/api/zz-scans/x/route.ts"]);
  });
});

describe("the method column of a rowed route file is checked against the shared route inventory", () => {
  const route = "src/app/api/pilot/zz/route.ts";
  const both = `${POST}export async function DELETE() { return new Response(null); }\n`;

  it("passes when the rows name exactly the file's write methods", () => {
    expect(routeMethodFailures(probe({ [route]: both }), [rowFor(route, "POST"), rowFor(route, "DELETE")], [])).toEqual([]);
  });

  it("fails an unrowed write method on a rowed file, and a row for a method the file does not export", () => {
    const root = probe({ [route]: both });
    expect(routeMethodFailures(root, [rowFor(route, "POST")], [])).toEqual([`write method has no row: DELETE ${route}`]);
    expect(routeMethodFailures(root, [rowFor(route, "POST"), rowFor(route, "DELETE"), rowFor(route, "PUT")], [])).toEqual([`row method is not exported: PUT ${route}`]);
  });

  it("fails a rowed route file that the inventory does not read", () => {
    const file = "src/app/zz/route.tsx";
    expect(routeMethodFailures(probe({ [file]: POST }), [rowFor(file, "POST")], [])).toEqual([`route inventory does not read the rowed file: ${file}`]);
  });

  it("checks a write route file rowed only as a server action", () => {
    const file = "src/app/api/pilot/zz-sa/route.ts";
    const root = probe({ [file]: `"use server";\n${POST}` });
    expect(routeMethodFailures(root, [rowFor(file, "server action")], [])).toEqual([`write method has no row: POST ${file}`]);
    expect(routeMethodFailures(root, [rowFor(file, "POST"), rowFor(file, "server action")], [])).toEqual([]);
    const tsx = "src/app/zz-sa/route.tsx";
    expect(routeMethodFailures(probe({ [tsx]: `"use server";\n${POST}` }), [rowFor(tsx, "server action")], []))
      .toEqual([`route inventory does not read the rowed file: ${tsx}`]);
  });
});

describe("a file that is both a write route file and a server action file needs both kinds of row", () => {
  const file = "src/app/api/pilot/zz-both/route.ts";
  const text = `"use server";\n${POST}export async function DELETE() { return new Response(null); }\n`;
  const files = () => discoverWriteFiles(probe({ [file]: text }));

  it("is found as both", () => {
    expect(files()).toEqual([{ file, route: true, serverAction: true }]);
  });

  it("passes with a row for each write method and a server action row", () => {
    const rows = [rowFor(file, "POST"), rowFor(file, "DELETE"), rowFor(file, "server action")];
    expect(coverageFailures(files(), rows, [])).toEqual([]);
    expect(routeMethodFailures(probe({ [file]: text }), rows, [])).toEqual([]);
  });

  it("fails when it is rowed only as a server action while the inventory reports a write method", () => {
    const rows = [rowFor(file, "server action")];
    expect(coverageFailures(files(), rows, [])).toEqual([]);
    expect(routeMethodFailures(probe({ [file]: text }), rows, [])).toEqual([`write method has no row: POST ${file}`, `write method has no row: DELETE ${file}`]);
  });

  it("fails when it is rowed only by its methods", () => {
    expect(coverageFailures(files(), [rowFor(file, "POST"), rowFor(file, "DELETE")], [])).toEqual([`server action file has no server action row: ${file}`]);
  });

  it("still reports a wholly unrowed file once, as unclassified", () => {
    expect(coverageFailures(files(), [], [])).toEqual([`unclassified write file: ${file}`]);
  });
});

describe("a route file whose markers fire but whose inventory reports no write method is cleared by a server action row or a file exclusion", () => {
  const all = (root: string, rows: readonly ActionRow[], outside: readonly OutsideEntry[] = []) => [
    ...coverageFailures(discoverWriteFiles(root), rows, outside), ...routeMethodFailures(root, rows, outside),
  ];
  const file = (prefix: string, reason = "why"): OutsideEntry => ({ prefix, reason });
  const inline = 'export async function GET() { return new Response(null); }\nasync function save() {\n  "use server";\n}\n';

  describe("(a) a GET-only route that names POST in a fetch call", () => {
    const route = "src/app/api/pilot/zz-fetch/route.ts";
    const root = () => probe({ [route]: `${GET}export const load = (u: string) => fetch(u, { method: "POST" });\n` });

    it("is unclassified without a row or an exclusion", () => {
      expect(all(root(), [])).toEqual([`unclassified write file: ${route}`]);
    });
    it("is cleared by an exclusion that names the file", () => {
      expect(all(root(), [], [file(route)])).toEqual([]);
    });
    it("is not cleared by a method row, nor by a server action row it does not hold", () => {
      expect(all(root(), [rowFor(route, "POST")])).toEqual([`row method is not exported: POST ${route}`]);
      expect(all(root(), [rowFor(route, "server action")])).toEqual([`row file is not a write file: server action ${route}`]);
    });
  });

  describe("(b) the same route with an inline server action", () => {
    const route = "src/app/api/pilot/zz-inline/route.ts";
    const root = () => probe({ [route]: `${inline}export const load = (u: string) => fetch(u, { method: "POST" });\n` });

    it("is cleared by a server action row alone", () => {
      expect(all(root(), [rowFor(route, "server action")])).toEqual([]);
    });
    it("is not cleared by a method row, and a file exclusion is not needed", () => {
      expect(all(root(), [rowFor(route, "POST"), rowFor(route, "server action")])).toEqual([`row method is not exported: POST ${route}`]);
      expect(all(root(), [], [file(route)])).toEqual([]);
    });
  });

  describe("(c) a GET-only parent route that names POST in a comment, and a child route with a POST row", () => {
    const parent = "src/app/api/pilot/zz/route.ts";
    const child = "src/app/api/pilot/zz/facts/route.ts";
    const root = () => probe({ [parent]: `// the child takes POST\n${GET}`, [child]: POST });

    it("passes with the parent excluded by file and the child rowed", () => {
      expect(all(root(), [rowFor(child, "POST")], [file(parent)])).toEqual([]);
    });
    it("does not let the file exclusion cover the child route file", () => {
      expect(all(root(), [], [file(parent)])).toEqual([`unclassified write file: ${child}`]);
    });
    it("keeps a folder exclusion covering every file under it", () => {
      expect(all(root(), [rowFor(child, "POST")], [file("src/app/api/pilot/zz/")])).toEqual([`write file both rowed and excluded: ${child}`]);
    });
    it("fails a file exclusion for a route file the inventory reports a write method for", () => {
      expect(all(root(), [], [file(child), file(parent)])).toEqual([`exclusion names a route file with a write method: POST ${child}`]);
    });
  });
});

describe("a route file the inventory does not read is cleared only by an exclusion that names it", () => {
  const all = (root: string, rows: readonly ActionRow[], outside: readonly OutsideEntry[] = []) => [
    ...coverageFailures(discoverWriteFiles(root), rows, outside), ...routeMethodFailures(root, rows, outside),
  ];
  const inline = `${GET}async function save() {\n  "use server";\n}\n// POST goes elsewhere\n`;
  it.each(["src/app/zz-sa/route.tsx", "src/app/pilot/zz-sa/route.ts", "src/app/api/zz-sa/route.js"])("%s: a server action row alone fails", (file) => {
    const root = probe({ [file]: inline });
    expect(all(root, [rowFor(file, "server action")])).toEqual([`route inventory does not read the rowed file: ${file}`]);
  });
  it.each(["src/app/zz-sa/route.tsx", "src/app/pilot/zz-sa/route.ts", "src/app/api/zz-sa/route.js"])("%s: a file-exact exclusion with a reason clears it", (file) => {
    const root = probe({ [file]: inline });
    expect(all(root, [], [{ prefix: file, reason: "why" }])).toEqual([]);
    expect(all(root, [], [{ prefix: file, reason: " " }])).toEqual([`exclusion has no reason: ${file}`]);
  });
  it("checks an exclusion for a reported write method only for route.ts under src/app/api", () => {
    const read = "src/app/api/zz/route.ts";
    const other = "src/app/zz/route.tsx";
    expect(all(probe({ [read]: POST }), [], [{ prefix: read, reason: "why" }])).toEqual([`exclusion names a route file with a write method: POST ${read}`]);
    expect(all(probe({ [other]: POST }), [], [{ prefix: other, reason: "why" }])).toEqual([]);
  });
});

describe("two disclosed limits are pinned so they cannot go stale silently", () => {
  it("exempts a symbolic link inside a __tests__ folder, and fails a linked __tests__ folder or a link named *.test.ts", () => {
    const root = probe({ "src/lib/__tests__/real.ts": "export {};\n", "src/lib/__tests__/sub/real.ts": "export {};\n", "src/lib/real.ts": "export {};\n" });
    symlinkSync(path.join(root, "src/lib/real.ts"), path.join(root, "src/lib/__tests__/link.ts"));
    symlinkSync(path.join(root, "src/lib/real.ts"), path.join(root, "src/lib/__tests__/sub/link.ts"));
    expect(() => discoverWriteFiles(root)).not.toThrow();
    const linkedDir = probe({ "src/lib/real/x.ts": "export {};\n" });
    symlinkSync(path.join(linkedDir, "src/lib/real"), path.join(linkedDir, "src/lib/__tests__"));
    expect(() => discoverWriteFiles(linkedDir)).toThrow(/symbolic link/);
    const linkedTest = probe({ "src/lib/real.ts": "export {};\n" });
    symlinkSync(path.join(linkedTest, "src/lib/real.ts"), path.join(linkedTest, "src/lib/x.test.ts"));
    expect(() => discoverWriteFiles(linkedTest)).toThrow(/symbolic link/);
  });

  it.each(['module["exports"] = { [m]: h };\n', "Object.defineProperty(exports, m, { value: h });\n"])("does not detect the CommonJS form %j", (text) => {
    const file = "src/app/api/zz-cjs/route.js";
    expect(discoverWriteFiles(probe({ [file]: text }))).toEqual([]);
  });
});

describe("the CommonJS marker allows white space before the dot, the bracket and the parenthesis", () => {
  it.each(["module . exports = h;\n", "exports [m] = h;\n", "exports . x = h;\n", "const r = require ('./h');\n"])("classifies %j", (text) => {
    const file = "src/app/api/zz-ws/route.js";
    expect(unclassified(probe({ [file]: text }))).toEqual([`unclassified write file: ${file}`]);
  });
});

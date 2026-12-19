import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { PROPOSAL_KINDS } from "@/domains/agents/proposal";

import { actionRows, notCovered, proposalTransportUsers, type ActionRow } from "./agent-action-map.data";
import {
  checkKinds, compareHandlers, compareTransportUsers, discoverHandlers, discoverRouteWrites, discoverServerActionFiles,
  discoverTransportFiles, apiSourceRoots,
} from "./agent-action-map.helpers";
import { renderActionMap } from "./agent-action-map.render";

const REAL = process.cwd();
const DOC = "docs/agent/action-map.md";
const data = { rows: actionRows, notCovered, proposalTransportUsers };

describe("pilot action map (real tree)", () => {
  it("is exactly the render of the typed data (run with -u to update it)", async () => {
    expect(existsSync(path.join(REAL, DOC))).toBe(true);
    await expect(renderActionMap(data)).toMatchFileSnapshot(path.join(REAL, DOC));
  });

  it("holds no carriage return", () => {
    expect(readFileSync(path.join(REAL, DOC), "utf8").includes("\r")).toBe(false);
  });

  it("has one row per write handler and no row without a handler", () => {
    expect(actionRows.length).toBeGreaterThan(0);
    expect(compareHandlers(discoverHandlers(REAL), actionRows)).toEqual([]);
  });

  it("keeps kinds on yes rows only and names every proposal kind", () => {
    expect(checkKinds(actionRows)).toEqual([]);
    expect(actionRows.filter((r) => r.assistantCanPropose).map((r) => r.handler)).toEqual([
      "src/app/api/pilot/agent/turn/route.ts",
      "src/app/api/pilot/agent/proposals/route.ts",
    ]);
  });

  it("lists every file that reaches a proposal transport, and only those", () => {
    expect(compareTransportUsers(discoverTransportFiles(REAL), proposalTransportUsers)).toEqual([]);
  });

  it("states the count in the header", () => {
    expect(renderActionMap(data)).toContain(`Assistant can propose: 2 of ${actionRows.length} write actions.`);
  });
});

describe("render", () => {
  const row = (over: Partial<ActionRow> = {}): ActionRow => ({
    action: "A | B", handler: "src/app/api/pilot/x/route.ts", method: "POST", changes: ["stock", "money"], domainFunction: "f",
    pages: "none", assistantCanPropose: false, kinds: [], note: "", ...over,
  });
  const make = (rows: ActionRow[]) => renderActionMap({ rows, notCovered: ["nc one"], proposalTransportUsers: [{ file: "src/a.ts", reason: "why" }] });

  it("computes the header, escapes pipes and holds every section", () => {
    const text = make([row(), row({ method: "DELETE", assistantCanPropose: true, kinds: ["receive.commit"] })]);
    expect(text).toContain("Assistant can propose: 1 of 2 write actions.");
    expect(text).toContain("| A \\| B | `src/app/api/pilot/x/route.ts` | POST | stock, money | f | none | no |  |  |");
    expect(text).toContain("| yes | `receive.commit` |");
    expect(text).toContain("- nc one");
    expect(text).toContain("- `src/a.ts`: why");
    expect(text).toContain("-u");
    expect(text.includes("\r")).toBe(false);
  });

  it("computes the server action sentence from the rows", () => {
    expect(make([row()])).toContain("None exist on main today");
    const withAction = make([row(), row({ handler: "src/app/pilot/x/actions.ts", method: "server action" })]);
    expect(withAction).not.toContain("None exist on main today");
    expect(withAction).toContain("1 such row is in the table.");
    expect(withAction).toContain("Assistant can propose: 0 of 2 write actions.");
  });

  it("gives the update command through the repo wrapper", () => {
    expect(make([row()])).toContain("bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/contracts/agent-action-map.test.ts -u");
  });

  it("changes when a row flips, so a stale file cannot pass", () => {
    expect(make([row()])).not.toBe(make([row({ assistantCanPropose: true, kinds: ["receive.commit"] })]));
  });
});

describe("kind checks", () => {
  const r = (over: Partial<ActionRow>): ActionRow => ({
    action: "a", handler: "h", method: "POST", changes: ["other"], domainFunction: "", pages: "", note: "",
    assistantCanPropose: false, kinds: [], ...over,
  });
  const all = (kinds: ActionRow["kinds"]) => r({ assistantCanPropose: true, kinds });

  it("fails a yes row without kinds, a no row with kinds and a kind no yes row holds", () => {
    expect(checkKinds([all(PROPOSAL_KINDS)])).toEqual([]);
    expect(checkKinds([all([])]).join()).toContain("yes row has no kinds");
    expect(checkKinds([r({ kinds: ["receive.commit"] }), all(PROPOSAL_KINDS)]).join()).toContain("no row has kinds");
    expect(checkKinds([all(["receive.commit"])]).join()).toContain("no yes row has the proposal kind receive.commit_prepared_cost");
  });

  it("compares kinds as typed values, never as substrings", () => {
    const failures = checkKinds([all(["receive.commit_prepared_cost"])]);
    expect(failures.join()).toContain("no yes row has the proposal kind receive.commit");
    expect(failures.join()).not.toContain("kind receive.commit_prepared_cost");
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
const rowFor = (file: string, method: string) => ({ handler: file, method: method as ActionRow["method"] });

describe("handler discovery fails when a rule is broken", () => {
  const route = "src/app/api/pilot/zz-probe-del/route.ts";
  const oneLine = 'import { a } from "x";export async function DELETE(){return a;}\n';
  const rootRoute = "export async function POST() { return new Response(null, { status: 204 }); }\n";

  it("fails for a write route with no row, even in the one-line export form", () => {
    const root = probeRoot({ [route]: oneLine });
    expect(compareHandlers(discoverHandlers(root), [])).toEqual([`write handler has no row: DELETE ${route}`]);
    expect(compareHandlers(discoverHandlers(root), [rowFor(route, "DELETE")])).toEqual([]);
  });

  it("does not list a GET-only route and ignores routes outside /api/pilot", () => {
    expect(discoverHandlers(probeRoot({ "src/app/api/other/route.ts": oneLine }))).toEqual([]);
  });

  it("fails for a row that names a handler that does not exist, or the wrong method", () => {
    const root = probeRoot({ [route]: oneLine });
    const rows = [rowFor(route, "DELETE"), rowFor("src/app/api/pilot/zz-probe-none/route.ts", "POST")];
    expect(compareHandlers(discoverHandlers(root), rows).join()).toContain("does not exist");
    expect(compareHandlers(discoverHandlers(root), [rowFor(route, "POST")]).join()).toContain("does not exist");
  });

  it("fails for a duplicate row", () => {
    const root = probeRoot({ [route]: oneLine });
    expect(compareHandlers(discoverHandlers(root), [rowFor(route, "DELETE"), rowFor(route, "DELETE")]).join()).toContain("duplicate row");
  });

  it("lists a write route at /api/pilot itself, in a route group and in a group above the pilot folder", () => {
    expect(discoverRouteWrites(probeRoot({ "src/app/api/pilot/route.ts": rootRoute }))).toContainEqual({ file: "src/app/api/pilot/route.ts", method: "POST" });
    const grouped = "src/app/api/pilot/(zz-probe-g)/route.ts";
    expect(discoverRouteWrites(probeRoot({ [grouped]: rootRoute }))).toContainEqual({ file: grouped, method: "POST" });
    const above = "src/app/api/(zz-probe-g)/pilot/route.ts";
    expect(discoverRouteWrites(probeRoot({ [above]: rootRoute }))).toContainEqual({ file: above, method: "POST" });
  });

  it("lists a write route in an api folder above route groups and serving a pilot URL", () => {
    const file = "src/app/(zz-probe-g)/api/pilot/zz/route.ts";
    const root = probeRoot({ [file]: rootRoute });
    expect(compareHandlers(discoverHandlers(root), [])).toEqual([`write handler has no row: POST ${file}`]);
    expect(compareHandlers(discoverHandlers(root), [rowFor(file, "POST")])).toEqual([]);
    const nested = "src/app/(zz-a)/(zz-b)/api/pilot/zz/route.ts";
    expect(discoverRouteWrites(probeRoot({ [nested]: rootRoute }))).toContainEqual({ file: nested, method: "POST" });
  });

  it("finds api folders through route groups only and ignores others", () => {
    const root = probeRoot({
      "src/app/(zz-g)/api/pilot/zz/route.ts": rootRoute,
      "src/app/zz-plain/api/pilot/zz/route.ts": rootRoute,
    });
    expect(apiSourceRoots(root)).toEqual(["src/app/api", "src/app/(zz-g)/api"]);
  });

  it("lists a write route under a dynamic segment right after /api, which can serve a pilot URL", () => {
    const file = "src/app/api/[zzArea]/zz/route.ts";
    expect(compareHandlers(discoverHandlers(probeRoot({ [file]: rootRoute })), [])).toEqual([`write handler has no row: POST ${file}`]);
  });

  const forms: [string, string][] = [
    ["a.ts", '"use server";\nexport async function save() {}\n'],
    ["b.js", "'use server'\nexport default async function () {}\n"],
    ["c.mjs", '"use server";\nexport const { go } = { go: async () => {} };\n'],
    ["d.tsx", 'export default function P() {\n  const o = { async save() {\n    "use server";\n  } };\n  return null;\n}\n'],
    ["e.jsx", "export const x = `use server`;\n"],
    ["f.ts", '"use server"\r\nexport async function save() {}\r\n'],
  ];
  it.each(forms)("fails for a server-action file with no row (%s)", (name, text) => {
    const file = `src/app/pilot/zz-probe-x/${name}`;
    const root = probeRoot({ [file]: text });
    expect(discoverServerActionFiles(root)).toEqual([{ file, method: "server action" }]);
    expect(compareHandlers(discoverHandlers(root), []).join()).toContain(`server action ${file}`);
    expect(compareHandlers(discoverHandlers(root), [rowFor(file, "server action")])).toEqual([]);
  });

  it("skips test files, __tests__ directories and files without the text", () => {
    const root = probeRoot({
      "src/app/pilot/zz-probe-x/a.test.ts": '"use server"',
      "src/app/pilot/zz-probe-x/b.spec.tsx": '"use server"',
      "src/app/pilot/zz-probe-x/__tests__/c.ts": '"use server"',
      "src/app/pilot/zz-probe-x/plain.ts": "export async function save() {}\n",
    });
    expect(discoverServerActionFiles(root)).toEqual([]);
  });

  it("fails when a symbolic link sits under src/app/pilot", () => {
    const root = probeRoot({ "src/app/pilot/zz-probe-x/real.ts": "export {};\n" });
    symlinkSync(path.join(root, "src/app/pilot/zz-probe-x/real.ts"), path.join(root, "src/app/pilot/zz-probe-x/link.ts"));
    expect(() => discoverServerActionFiles(root)).toThrow(/symbolic link/);
  });
});

describe("proposal transport allowlist fails closed", () => {
  const user = "src/app/api/pilot/agent/zz-probe-p/route.ts";
  const found = (files: Record<string, string>) => discoverTransportFiles(probeRoot(files));

  it("finds each marker in any non-test file under src and skips test files", () => {
    const root = probeRoot({
      [user]: "createProposalOnlyWriter();\n",
      "src/lib/a.ts": "createProposalWriter(x)\n",
      "src/lib/b.js": 'rpc("pilot_agent_propose")\n',
      "src/lib/c.test.ts": "createProposalWriter\n",
      "src/lib/d.ts": "export const quiet = 1;\n",
    });
    expect(discoverTransportFiles(root)).toEqual([user, "src/lib/a.ts", "src/lib/b.js"].sort());
  });

  it("fails for a new path to a proposal that is not listed, in an export or a comment", () => {
    for (const text of ["export { createProposalOnlyWriter } from './x';\n", "const n = 'pilot_' + 'agent'; // pilot_agent_propose\n"]) {
      expect(compareTransportUsers(found({ [user]: text }), []).join()).toContain(`not listed: ${user}`);
    }
  });

  it("names the propose-only client's path and fetch as markers", () => {
    const files = {
      [user]: 'import { PROPOSE_RPC_PATH } from "@/adapters/agents/proposal-only-client";\nexport async function POST() { await fetch(PROPOSE_RPC_PATH); }\n',
      "src/lib/zz-f.ts": "const f = proposalOnlyFetch(fetch);\n",
    };
    expect(found(files)).toEqual([user, "src/lib/zz-f.ts"].sort());
  });

  it("fails for a listed file that holds no marker, and for a file listed twice", () => {
    expect(compareTransportUsers(found({ [user]: "export {};\n" }), [{ file: user }]).join()).toContain("holds no proposal transport marker");
    expect(compareTransportUsers([user], [{ file: user }, { file: user }]).join()).toContain("listed twice");
    expect(compareTransportUsers([user], [{ file: user }])).toEqual([]);
  });

  it("fails when a symbolic link sits under src", () => {
    const root = probeRoot({ "src/lib/real.ts": "export {};\n" });
    symlinkSync(path.join(root, "src/lib/real.ts"), path.join(root, "src/lib/link.ts"));
    expect(() => discoverTransportFiles(root)).toThrow(/symbolic link/);
  });

  it("lists the function migration 0170 defines to create a proposal", () => {
    const sql = readFileSync(path.join(REAL, "supabase/migrations/0170_agent_receiving_proposals.sql"), "utf8");
    expect(existsSync(path.join(REAL, "supabase/migrations/0170_agent_receiving_proposals.sql"))).toBe(true);
    expect(sql).toContain("create function public.pilot_agent_propose(");
  });
});

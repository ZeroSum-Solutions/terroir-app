import { existsSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import { PROPOSAL_KINDS } from "@/domains/agents/proposal";

import { CLEARING_CASES, type ClearingCase } from "./agent-action-map.clearing";
import { actionRows, consumerRoutes, notCovered, outsideTheMap, proposalTransportUsers, scope, type ActionRow } from "./agent-action-map.data";
import {
  checkKinds, compareTransportUsers, coverageFailures, discoverTransportFiles, discoverWriteFiles, routeMethodFailures,
  TRANSPORT_MARKERS, unsupportedRouterRoots,
} from "./agent-action-map.helpers";
import { probeRoots } from "./agent-action-map.probe";
import { POINTER, renderActionMap } from "./agent-action-map.render";

const REAL = process.cwd();
const DOC = "docs/agent/action-map.md";
const data = { scope, rows: actionRows, notCovered, outsideTheMap, clearingCases: CLEARING_CASES, proposalTransportUsers };

/**
 * Sentences that mention an exclusion, other than the pointer line. Only the table rows of "Clearing cases" and the list
 * lines of "Not covered" are exempt: they are where the rule is stated as cases and as a list. Every other line,
 * including the Clearing cases intro and lead-in lines, is prose.
 */
function exclusionProse(text: string): string[] {
  return text.split(/^## /m).flatMap((section) => {
    const [title = "", ...lines] = section.split("\n");
    const prose = lines.filter((line) => !(title === "Clearing cases" && line.startsWith("|")) && !(title === "Not covered" && line.startsWith("- ")));
    return prose.join(" ").trim().split(/(?<=\.)\s+/).filter((sentence) => /\bexclusions?\b/i.test(sentence) && sentence.trim() !== POINTER);
  });
}

describe("pilot action map (real tree)", () => {
  it("is exactly the render of the typed data (run with -u to update it)", async () => {
    expect(existsSync(path.join(REAL, DOC))).toBe(true);
    await expect(renderActionMap(data)).toMatchFileSnapshot(path.join(REAL, DOC));
  });

  it("holds no carriage return", () => {
    expect(readFileSync(path.join(REAL, DOC), "utf8").includes("\r")).toBe(false);
  });

  it("covers every write file under src by a row or an outside-the-map exclusion, and has no stale row or exclusion", () => {
    expect(actionRows.length).toBeGreaterThan(0);
    expect(outsideTheMap.length).toBeGreaterThan(0);
    expect(unsupportedRouterRoots(REAL)).toEqual([]);
    expect(coverageFailures(discoverWriteFiles(REAL), actionRows, outsideTheMap)).toEqual([]);
  });

  /** A method that answers "not ready" before it does anything else, at least while the fake switch is off. */
  const isStub = (file: string, method: string) => new RegExp(
    `^export async function ${method}\\([^)]*\\): Promise<Response> \\{\\s*(?:if \\(!pilotFakesOn\\(\\)\\) )?return notReady\\(\\);`, "mu",
  ).test(readFileSync(path.join(REAL, file), "utf8"));

  it.each(Object.entries(consumerRoutes))("says the truth about the consumer route %s, which is %s", async (name, state) => {
    const folder = `src/app/api/pilot/${name}/`, file = `${folder}route.ts`;
    const wrong = `/api/pilot/${name}: change its line in agent-action-map.data.ts, as rule 13 of the consumer build plan says`;
    expect({ GET: isStub(file, "GET"), POST: isStub(file, "POST") }, wrong).toEqual({ GET: state === "not connected", POST: true });
    // The line speaks for the whole folder, so nothing else in it may write.
    expect(discoverWriteFiles(REAL).map((found) => found.file).filter((found) => found.startsWith(folder)), wrong).toEqual([file]);
    expect(readFileSync(path.join(REAL, file), "utf8"), wrong).not.toMatch(/\b(?:PUT|PATCH|DELETE)\b/u);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const route = await import(`../../app/api/pilot/${name}/route.ts`) as Record<string, (request: Request) => Promise<Response>>;
    for (const method of state === "reads" ? ["POST"] : ["GET", "POST"]) {
      const answer = await route[method](new Request(`http://127.0.0.1:3140/api/pilot/${name}`, { method, ...(method === "POST" ? { body: "{}" } : {}) }));
      expect([method, answer.status, await answer.json()], wrong).toEqual([method, 503, expect.objectContaining({ code: "not_ready" })]);
    }
  });

  it("has no row for a method that is still a stub", () => {
    expect(actionRows.filter((row) => row.method !== "server action" && isStub(row.handler, row.method)).map((row) => row.handler)).toEqual([]);
  });

  it("has a row for each write method of each rowed route file, by the shared route inventory", () => {
    expect(routeMethodFailures(REAL, actionRows, outsideTheMap)).toEqual([]);
  });

  it("keeps kinds on yes rows only, names every proposal kind, and has exactly the two yes rows", () => {
    expect(checkKinds(actionRows)).toEqual([]);
    expect(actionRows.filter((r) => r.assistantCanPropose).map((r) => r.handler)).toEqual([
      "src/app/api/pilot/agent/turn/route.ts",
      "src/app/api/pilot/agent/proposals/route.ts",
    ]);
  });

  it("lists every file that names a proposal transport marker, and only those", () => {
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
  const clearing: ClearingCase[] = [
    { label: "c | one", files: { "src/app/zz/route.tsx": "post" }, rows: [{ handler: "src/app/zz/route.tsx", method: "server action" }],
      outside: [{ prefix: "src/app/zz/", reason: " " }], expected: { kind: "fails", failures: ["f one", "f two"] } },
    { label: "c two", files: {}, rows: [], outside: [{ prefix: "src/app/zz/route.tsx", reason: "why" }], expected: { kind: "throws", code: "APIINV001" } },
  ];
  const make = (rows: ActionRow[]) => renderActionMap({
    scope: ["scope one", "scope two"], rows, notCovered: ["nc one"], outsideTheMap: [{ prefix: "src/zz/", reason: "out why" }], clearingCases: clearing,
    proposalTransportUsers: [{ file: "src/a.ts", reason: "why" }],
  });

  it("computes the header, escapes pipes and holds every section", () => {
    const text = make([row(), row({ method: "DELETE", assistantCanPropose: true, kinds: ["receive.commit"] })]);
    expect(text.split("\n").filter((l) => l.startsWith("#"))).toEqual([
      "# Pilot action map",
      "## What counts as a write",
      "## The \"assistant can propose\" column",
      "## Write actions",
      "## Outside the map",
      "## Clearing cases",
      "## Not covered",
      "## Files that name a proposal transport marker",
    ]);
    expect(text).toContain("Assistant can propose: 1 of 2 write actions.");
    expect(text).toContain("| A \\| B | `src/app/api/pilot/x/route.ts` | POST | stock, money | f | none | no |  |  |");
    expect(text).toContain("| yes | `receive.commit` |");
    expect(text).toContain("- nc one");
    expect(text).toContain("- `src/zz/`: out why");
    expect(text).toContain("- `src/a.ts`: why");
    expect(text).toContain("-u");
    expect(text.includes("\r")).toBe(false);
  });

  it("opens the coverage section with the scope paragraph", () => {
    expect(make([row()])).toContain("## What counts as a write\n\nscope one\nscope two\n\nCoverage is decided by file");
  });

  it("computes the server action sentence from the rows", () => {
    expect(make([row()])).toContain("No row in the table has method `server action` today.");
    const withAction = make([row(), row({ handler: "src/app/pilot/x/actions.ts", method: "server action" })]);
    expect(withAction).not.toContain("No row in the table has method `server action`");
    expect(withAction).toContain("1 such row is in the table.");
    expect(withAction).toContain("Assistant can propose: 0 of 2 write actions.");
  });

  it("computes the read-in-effect sentence from the rows", () => {
    expect(make([row()])).toContain("No listed route is read in effect.");
    const one = make([row({ handler: "src/app/api/pilot/zz/advice/route.ts", readInEffect: true })]);
    expect(one).toContain("One `POST` route (`advice`) is read in effect but is listed, because method alone cannot tell.");
    const two = make([
      row({ handler: "src/app/api/pilot/zz/advice/route.ts", readInEffect: true }),
      row({ handler: "src/app/api/pilot/zz/recheck/route.ts", method: "PUT", readInEffect: true }),
    ]);
    expect(two).toContain("Two routes (`advice` `POST` and `recheck` `PUT`) are read in effect but are listed, because method alone cannot tell.");
  });

  it("states no clearing rule as prose: it points to the clearing cases and prints them as a table", () => {
    const text = make([row()]);
    const flat = text.replace(/\s+/g, " ");
    expect(text.split(POINTER).length - 1).toBe(2);
    for (const gone of [
      "is cleared by a `server action` row", "is cleared only by an exclusion that names the file exactly", "trusted on its reason",
      "needs one row for each write method the shared route inventory", "needs both: a row for each write method", "never covers another route file",
      "sits under exactly one of these", "is a folder and covers every file under it", "covers no write file fails the test", "outside the exclusions in",
    ]) expect(flat).not.toContain(gone);
    expect(text).toContain("| Case | Files | Rows | Exclusions | Outcome |");
    expect(text).toContain("| c \\| one | `src/app/zz/route.tsx`: a `POST` export | `server action` `src/app/zz/route.tsx` | `src/app/zz/` (folder, blank reason) | fails: `f one`; `f two` |");
    expect(text).toContain("| c two |  | none | `src/app/zz/route.tsx` (file) | throws `APIINV001` |");
    expect(text).toContain("Every case also holds `src/app/api/pilot/zz-base/route.ts` (a `POST` export) with a\n`POST` row");
    expect(flat).toContain("A symbolic link under `src/` outside a `__tests__` folder fails the test.");
    expect(flat).toContain("with optional white space around the `.` of `module.exports` and before the `.`, the `[` or the `(` of the others");
    expect(flat).not.toContain("with optional white space before the `.`, the `[` or the `(`.");
  });

  it("mentions an exclusion in prose only in the pointer lines, outside the Clearing cases table rows and the Not covered list lines", () => {
    expect(exclusionProse(make([row()]))).toEqual([]);
  });

  it("checks the Clearing cases intro and lead-in sentences, and the lists outside Not covered, as prose", () => {
    const text = make([row()]);
    const sentence = "An exclusion clears a file.";
    expect(exclusionProse(text.replace("## Clearing cases\n\n", `## Clearing cases\n\n${sentence}\n`))).toEqual([sentence]);
    expect(exclusionProse(text.replace("The exact text of each probe file content:", `${sentence} The exact text of each probe file content:`))).toEqual([sentence]);
    expect(exclusionProse(text.replace("- `src/zz/`: out why", `- \`src/zz/\`: out why. ${sentence}`))).toEqual([sentence]);
    expect(exclusionProse(text.replace("| Case | Files |", `| ${sentence} | Files |`))).toEqual([]);
    expect(exclusionProse(text.replace("- nc one", `- nc one. ${sentence}`))).toEqual([]);
  });

  it("gives the update command through the repo wrapper", () => {
    expect(make([row()])).toContain("bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/contracts/agent-action-map.test.ts -u");
  });

  it("renders a different text when one row flips", () => {
    expect(make([row()])).not.toBe(make([row({ assistantCanPropose: true, kinds: ["receive.commit"] })]));
  });
});

describe("the real data wording", () => {
  const all = renderActionMap(data);
  const flat = all.replace(/\s+/g, " ");
  it("states no clearing rule as prose in the real rendered doc", () => {
    expect(exclusionProse(all)).toEqual([]);
    expect(exclusionProse(readFileSync(path.join(REAL, DOC), "utf8"))).toEqual([]);
  });

  it("states the write path, the policy gap and the new not-covered forms", () => {
    expect(flat).toContain("Coverage reads text markers, so it does not defend against source written to evade it");
    expect(flat).not.toContain("It reads text markers and does not parse the code");
    expect(flat).toContain("The assistant's only write path is its runtime transport allowlist");
    expect(flat).not.toContain("can only reach what its runtime transport allowlist names");
    expect(all).toContain("`agent/turn` is in the route policy (`src/lib/pilot/route-policy.ts`), so people reach it from Ask Terroir");
    expect(all).toContain("`pageExtensions` set in a module that the root config imports and spreads");
    expect(all).toContain("builds the method name at run time");
    expect(flat).not.toContain("A rowed route file of another name or place fails the test until that inventory reads it");
    expect(flat).toContain("reads only files named `route.ts` under `src/app/api`. For a route file of another name or place, see \"Clearing cases\" above.");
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

  it("fails a row that names one kind twice", () => {
    expect(checkKinds([all(["receive.commit", "receive.commit_prepared_cost", "receive.commit"])])).toEqual(["kind named twice on one row: receive.commit: POST h"]);
  });
});

// Probes live in a temporary directory with the same layout, created and removed by the suite.
const probes = probeRoots();
afterAll(probes.cleanup);
const probeRoot = probes.make;

describe("proposal transport allowlist fails closed", () => {
  const user = "src/app/api/pilot/agent/zz-probe-p/route.ts";
  const found = (files: Record<string, string>) => discoverTransportFiles(probeRoot(files));

  it("finds each marker in a non-test file under src and skips a test file", () => {
    const root = probeRoot({
      [user]: "createProposalOnlyWriter();\n",
      "src/lib/a.ts": "createProposalWriter(x)\n",
      "src/lib/b.js": 'rpc("pilot_agent_propose")\n',
      "src/lib/c.test.ts": "createProposalWriter\n",
      "src/lib/d.ts": "export const quiet = 1;\n",
    });
    expect(discoverTransportFiles(root)).toEqual([user, "src/lib/a.ts", "src/lib/b.js"].sort());
  });

  it("fails for an unlisted file that names a marker in an export or a comment", () => {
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
    expect(compareTransportUsers(found({ [user]: "export {};\n" }), [{ file: user, reason: "why" }]).join()).toContain("holds no proposal transport marker");
    expect(compareTransportUsers([user], [{ file: user, reason: "why" }, { file: user, reason: "why" }]).join()).toContain("listed twice");
    expect(compareTransportUsers([user], [{ file: user, reason: "why" }])).toEqual([]);
  });

  it("fails for a listed file whose reason is empty", () => {
    expect(compareTransportUsers([user], [{ file: user, reason: "" }])).toEqual([`transport user has no reason: ${user}`]);
    expect(compareTransportUsers([user], [{ file: user, reason: "  " }])).toEqual([`transport user has no reason: ${user}`]);
  });

  it("throws when a symbolic link sits under src", () => {
    const root = probeRoot({ "src/lib/real.ts": "export {};\n" });
    symlinkSync(path.join(root, "src/lib/real.ts"), path.join(root, "src/lib/link.ts"));
    expect(() => discoverTransportFiles(root)).toThrow(/symbolic link/);
  });

  it("uses as a marker the function migration 0170 defines to create a proposal", () => {
    const migration = path.join(REAL, "supabase/migrations/0170_agent_receiving_proposals.sql");
    expect(existsSync(migration)).toBe(true);
    const sql = readFileSync(migration, "utf8");
    expect(sql).toContain("create function public.pilot_agent_propose(");
    expect(TRANSPORT_MARKERS).toContain("pilot_agent_propose");
  });
});

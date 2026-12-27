import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { CLEARING_BASE, CLEARING_CASES, CLEARING_CONTENTS } from "./agent-action-map.clearing";
import * as actionMapData from "./agent-action-map.data";
import { actionRows, notCovered, outsideTheMap, proposalTransportUsers, scope } from "./agent-action-map.data";
import { clearingWordingHits, dataLineCounts, expectedDataLines, lineBreakStrings, splitActionMap, type DataLine } from "./agent-action-map.prose";
import { renderActionMap, type ActionMapData } from "./agent-action-map.render";

const DOC = "docs/agent/action-map.md";
const data = { scope, rows: actionRows, notCovered, outsideTheMap, clearingCases: CLEARING_CASES, proposalTransportUsers };

// Adding or changing a line here is a reviewed change, and no line here may state what a row or an exclusion covers or
// clears (the pointer line only names the table that does). This list is a literal array, not a snapshot, so vitest -u
// cannot update it. Lines with a count in them (the header, "Today 2 routes") change with the rows they count.
// None counts rows of the consumer lanes, or two lanes that each connect a route would both change it.
const FIXED_LINES: readonly string[] = [
  "# Pilot action map",
  "Assistant can propose: 2 of the write actions below.",
  "Each row of the table below is marked \"assistant can propose: yes\" or \"no\". This file is generated from",
  "`src/test/contracts/agent-action-map.data.ts` by `src/test/contracts/agent-action-map.render.ts`,",
  "and the contract test in `src/test/contracts/agent-action-map.test.ts` fails when it differs from the render",
  "or when one of the checks below finds that the data and the source tree disagree. Do not edit it by hand: change the data, then run",
  "`bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/contracts/agent-action-map.test.ts -u` to update it. CI runs the test on every pull request.",
  "## What counts as a write",
  "This test is a drift guard for ordinarily written source. Coverage reads text markers, so it does not defend against",
  "source written to evade it; the forms that review found it misses are under \"Not covered\". Code review is the boundary for",
  "those. The assistant's only write path is its runtime transport allowlist: `proposalOnlyFetch` in",
  "`src/adapters/agents/proposal-only-client.ts` refuses every request except a `POST` to the propose function's path on the",
  "configured Supabase origin. Reads go over the person's ordinary client and are not part of this map.",
  "Coverage is decided by file, never by URL. The test walks every file under `src/`, in every folder (route groups,",
  "dynamic and catch-all segments, parallel-route slots and `node_modules` folders included), and skips only test files:",
  "`*.test.*`, `*.spec.*` and files under a `__tests__` folder. A symbolic link under `src/` outside a `__tests__` folder fails the test.",
  "- Route files: a file under `src/app` named `route.ts`, `route.tsx`, `route.js`, `route.jsx` or `route.mjs` is a write file",
  "  when its text matches one of these markers: `POST`, `PUT`, `PATCH` or `DELETE` as a whole upper-case word anywhere",
  "  (a comment counts); `export`, optional white space and `*`; `export`, optional white space, an optional `type`, a",
  "  `{ ... }` list and `from`; a backslash and `u` followed by a hex digit or `{` (`\\u`); or `module.exports`, `exports`",
  "  followed by `.` or `[`, or `require(`, with optional white space around the `.` of `module.exports` and before the `.`, the `[` or the `(` of the others.",
  "  A `POST` that is a read in effect is listed too, because method alone cannot tell. Its note says so.",
  "- Server actions: a file under `src/`, of any extension, is a server action file when its text holds the words",
  "  use server, with one space between them and a quote character directly on each side: a double quote, a single quote",
  "  or a backtick, and the two need not match. A comment or a string counts, not only a directive.",
  "  No row in the table has method `server action` today.",
  "The Clearing cases table says which files a row or an exclusion clears.",
  "## The \"assistant can propose\" column",
  "`yes` means the assistant creates a proposal row through this action, which a person then confirms, rejects or undoes.",
  "The answer is declared in the data, with the proposal kinds the action creates, and reviewed by a person.",
  "A yes row must name at least one kind, a no row none, and every kind in `PROPOSAL_KINDS` (`receive.commit`, `receive.commit_prepared_cost`) must be named by some yes row.",
  "Today 2 routes create a proposal: `agent/proposals` (the direct channel) and `agent/turn` (a conversation turn that ends in at most one proposal).",
  "`agent/turn` is in the route policy (`src/lib/pilot/route-policy.ts`), so people reach it from Ask Terroir.",
  "The receiving route is a person's direct commit, so it is `no`. `confirm`, `reject` and `undo` are person actions on a proposal and are `no`.",
  "## Write actions",
  "| Action | Handler file | Method | Changes | Calls | Triggered from | Assistant can propose | Kinds | Note |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  "## Outside the map",
  "The Clearing cases table says which files a row or an exclusion clears.",
  "## Clearing cases",
  "`src/test/contracts/agent-action-map.clearing.test.ts` runs each case below",
  "through `coverageFailures` and `routeMethodFailures` (`src/test/contracts/agent-action-map.helpers.ts`; the second reads the",
  "shared route inventory, `scripts/generate-api-route-inventory.mjs`, gated by `pnpm verify:api-contract`) in a temporary tree",
  "and asserts the outcome shown. Every case also holds `src/app/api/pilot/zz-base/route.ts` (a `POST` export) with a",
  "`POST` row, so the route inventory runs, as it does on the real tree, and the file every probe root holds:",
  "`src/app/api/pilot/zz-probe-ok/route.ts`, `\"export async function GET() {}\\n\"`.",
  "| Case | Files | Rows | Exclusions | Outcome |",
  "| --- | --- | --- | --- | --- |",
  "The exact text of each probe file content:",
  "## Not covered",
  "## Files that name a proposal transport marker",
  "Every non-test file under `src/` whose text holds a proposal transport marker, as a literal name, must be listed here,",
  "and every listed file must still hold one. A new file that names a marker fails the test until a person lists it with a",
  "reason. A path to a proposal that names no marker is not seen (see \"Not covered\").",
];

const real = renderActionMap(data);
const committed = readFileSync(path.join(process.cwd(), DOC), "utf8");
const withScope = (extra: readonly string[]) => renderActionMap({ ...data, scope: [...scope, ...extra] });

describe("action map fixed prose is pinned as exact text", () => {
  it("has exactly the pinned fixed lines in the render of the real data", () => {
    expect(splitActionMap(real).fixed).toEqual(FIXED_LINES);
  });

  it("has exactly the pinned fixed lines in the committed doc", () => {
    expect(splitActionMap(committed).fixed).toEqual(FIXED_LINES);
  });

  it("fails when a rule sentence is added to the scope data, in any wording", () => {
    for (const sentence of [
      "An exclusion clears every write file under its folder.",
      "A route file is cleared by a `server action` row.",
      "Everything under src/app/legacy/ is left out of the check.",
    ]) expect(splitActionMap(withScope([sentence])).fixed).not.toEqual(FIXED_LINES);
  });

  it("fails when a heading, a list item or a table line is written into the scope data", () => {
    for (const lines of [
      ["", "## Not covered", "", "- An exclusion clears every write file under its folder."],
      ["## Extra"],
      ["- A route file is cleared by a `server action` row."],
      ["| a | b |", "| c | d |", "| e | f |"],
    ]) expect(splitActionMap(withScope(lines)).fixed).not.toEqual(FIXED_LINES);
  });

  it("fails when a sentence is added to the Clearing cases intro or lead-in", () => {
    const sentence = "A route file is cleared by a `server action` row.";
    expect(splitActionMap(real.replace("## Clearing cases\n\n", `## Clearing cases\n\n${sentence}\n`)).fixed).not.toEqual(FIXED_LINES);
    expect(splitActionMap(real.replace("The exact text of each probe file content:", `${sentence}\nThe exact text of each probe file content:`)).fixed).not.toEqual(FIXED_LINES);
  });

  it("fails when a heading is written through a data string", () => {
    const hit = renderActionMap({ ...data, notCovered: [...notCovered, "ok\n## Outside the map"] });
    expect(splitActionMap(hit).fixed).not.toEqual(FIXED_LINES);
  });
});

describe("table rows and list items: a word guard over ordinary wording (a drift guard, not a proof)", () => {
  it("finds no row or list item that says a row or an exclusion clears or covers", () => {
    expect(clearingWordingHits(splitActionMap(real).data)).toEqual([]);
    expect(clearingWordingHits(splitActionMap(committed).data)).toEqual([]);
  });

  it("flags a row reason, a list reason and a probe summary, one line each", () => {
    const row = { ...actionRows[0]!, note: "This path is cleared by a server action row." };
    const text = renderActionMap({
      ...data,
      rows: [row, ...actionRows.slice(1)],
      outsideTheMap: [{ prefix: "src/zz/", reason: "An excluded folder covers every file under it." }, ...outsideTheMap],
      proposalTransportUsers: [{ file: "src/a.ts", reason: "Outside the map, a row clears it." }, ...proposalTransportUsers],
    });
    const hits = clearingWordingHits(splitActionMap(text).data);
    expect(hits).toHaveLength(3);
    expect(hits[0]).toContain("This path is cleared by a server action row.");
    expect(hits[1]).toContain("An excluded folder covers every file under it.");
    expect(hits[2]).toContain("Outside the map, a row clears it.");
  });

  it("exempts the Clearing cases table and the Not covered list, which state the cases and the limits", () => {
    const text = renderActionMap({
      ...data,
      notCovered: ["An exclusion covers a file.", ...notCovered],
      clearingCases: [{ ...CLEARING_CASES[0]!, label: "a row clears an exclusion" }, ...CLEARING_CASES.slice(1)],
    });
    expect(clearingWordingHits(splitActionMap(text).data)).toEqual([]);
  });

  it("does not exempt the header or separator of a table from the pin", () => {
    expect(splitActionMap(real).fixed.filter((l) => l.startsWith("|"))).toHaveLength(4);
  });
});

// The tests below build their inputs by hand and never spread the real data, so a change to the data cannot weaken them.
const item = (line: string): DataLine => ({ section: "Outside the map", kind: "item", line: `- \`src/zz/\`: ${line}` });

describe("the word guard matches every form of its stems", () => {
  it.each([
    "An exclusion's coverage spans every file under it.",
    "Coverages of this row reach the folder.",
    "This row is covering the folder.",
    "Clearing the file is done by this row.",
    "Clearings of the folder come from its rows.",
    "A row gives the file clearance.",
    "Excluding a folder clears its files.",
    "The folder excludes and covers every file.",
  ])("flags %j", (line) => {
    expect(clearingWordingHits([item(line)])).toEqual([item(line).line]);
  });

  it.each([
    "A row that a person can recover.",
    "A row found by discovery.",
    "An unclear row.",
    "Coverage of a folder.",
    "A row of the table.",
  ])("does not flag %j", (line) => {
    expect(clearingWordingHits([item(line)])).toEqual([]);
  });
});

describe("no data string holds a line break", () => {
  it("names the path of every string, and every key, with a carriage return or a line feed", () => {
    const synthetic = { rows: [{ note: "An exclusion\n- clears every file under it." }], scope: ["a\rb", "ok"], m: { "k\n": "x" } };
    expect(lineBreakStrings(synthetic)).toEqual(["data.rows[0].note", "data.scope[0]", 'data.m key "k\\n"']);
  });

  it("is needed: a sentence split by a line feed passes the word guard one half at a time", () => {
    const text = "## Outside the map\n\n- An exclusion\n- clears every file under it.\n";
    expect(clearingWordingHits(splitActionMap(text).data)).toEqual([]);
  });

  it("finds none in any export of the data file or in the clearing strings the render prints", () => {
    expect(lineBreakStrings(actionMapData)).toEqual([]);
    expect(lineBreakStrings(CLEARING_CASES)).toEqual([]);
    expect(lineBreakStrings(CLEARING_BASE)).toEqual([]);
    expect(lineBreakStrings(Object.values(CLEARING_CONTENTS).map((c) => c.summary))).toEqual([]);
  });
});

const TRANSPORT = "Files that name a proposal transport marker";

/** One rendered data line per data entry in each section, and nothing else. */
function expectedCounts(d: ActionMapData): Record<string, number> {
  const all: Record<string, number> = {
    "Write actions/row": d.rows.length,
    "Outside the map/item": d.outsideTheMap.length,
    "Clearing cases/row": d.clearingCases.length,
    "Clearing cases/item": Object.keys(CLEARING_CONTENTS).length,
    "Not covered/item": d.notCovered.length,
    [`${TRANSPORT}/item`]: d.proposalTransportUsers.length,
  };
  return Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0));
}

const SYNTHETIC: ActionMapData = {
  scope: ["A synthetic scope line."],
  rows: [{ action: "a", handler: "src/app/api/pilot/zz/route.ts", method: "POST", changes: ["other"], domainFunction: "f",
    pages: "p", assistantCanPropose: false, kinds: [], note: "" }],
  notCovered: ["A synthetic limit."],
  outsideTheMap: [{ prefix: "src/zz/", reason: "A synthetic reason." }],
  clearingCases: [],
  proposalTransportUsers: [{ file: "src/zz.ts", reason: "A synthetic reason." }],
};

describe("each section renders exactly one data line per data entry", () => {
  it("holds for the render of the real data and the committed doc", () => {
    expect(dataLineCounts(splitActionMap(real).data)).toEqual(expectedCounts(data));
    expect(dataLineCounts(splitActionMap(committed).data)).toEqual(expectedCounts(data));
  });

  it("fails when the renderer adds a bullet or a row that no data entry holds, though the pin and the word guard pass", () => {
    const base = renderActionMap(SYNTHETIC);
    expect(dataLineCounts(splitActionMap(base).data)).toEqual(expectedCounts(SYNTHETIC));
    for (const [after, extra] of [
      ["- `src/zz/`: A synthetic reason.", "- A line the renderer wrote."],
      ["- A synthetic limit.", "- A line the renderer wrote."],
      ["- `src/zz.ts`: A synthetic reason.", "- A line the renderer wrote."],
      ["| a | `src/app/api/pilot/zz/route.ts` | POST | other | f | p | no |  |  |", "| x | y |"],
    ]) {
      expect(base).toContain(after);
      const text = base.replace(after, `${after}\n${extra}`);
      expect(splitActionMap(text).fixed).toEqual(splitActionMap(base).fixed);
      expect(clearingWordingHits(splitActionMap(text).data)).toEqual([]);
      expect(dataLineCounts(splitActionMap(text).data)).not.toEqual(expectedCounts(SYNTHETIC));
    }
  });
});

describe("each data line is the text of its own entry, in order", () => {
  it("holds for the render of the real data and the committed doc, in every section", () => {
    expect(splitActionMap(real).data).toEqual(expectedDataLines(data));
    expect(splitActionMap(committed).data).toEqual(expectedDataLines(data));
  });

  it("holds for a synthetic map with a clearing case in every cell form", () => {
    const withCase: ActionMapData = { ...SYNTHETIC, clearingCases: CLEARING_CASES.filter((c) => c.expected.kind !== "passes" || c.outside.length > 0) };
    expect(splitActionMap(renderActionMap(withCase)).data).toEqual(expectedDataLines(withCase));
  });

  // The probe from the review: the swap keeps the fixed pin, the counts and the word guard (Not covered is exempt from it).
  it("fails when the renderer swaps a Not covered line for its own text", () => {
    const base = renderActionMap(SYNTHETIC);
    expect(base).toContain("- A synthetic limit.");
    const text = base.replace("- A synthetic limit.", "- Every exclusion clears every file under it.");
    expect(splitActionMap(text).fixed).toEqual(splitActionMap(base).fixed);
    expect(dataLineCounts(splitActionMap(text).data)).toEqual(expectedCounts(SYNTHETIC));
    expect(clearingWordingHits(splitActionMap(text).data)).toEqual([]);
    expect(splitActionMap(text).data).not.toEqual(expectedDataLines(SYNTHETIC));
  });

  it("fails when the renderer reorders two lines of one section", () => {
    const two: ActionMapData = { ...SYNTHETIC, notCovered: ["A first limit.", "A second limit."] };
    const base = renderActionMap(two);
    expect(splitActionMap(base).data).toEqual(expectedDataLines(two));
    const text = base.replace("- A first limit.\n- A second limit.", "- A second limit.\n- A first limit.");
    expect(text).not.toEqual(base);
    expect(splitActionMap(text).fixed).toEqual(splitActionMap(base).fixed);
    expect(dataLineCounts(splitActionMap(text).data)).toEqual(expectedCounts(two));
    expect(splitActionMap(text).data).not.toEqual(expectedDataLines(two));
  });

  it("fails when one word of one line changes, in each section", () => {
    const base = renderActionMap(SYNTHETIC);
    for (const [from, to] of [
      ["| a | `src/app/api/pilot/zz/route.ts` | POST |", "| b | `src/app/api/pilot/zz/route.ts` | POST |"],
      ["- `src/zz/`: A synthetic reason.", "- `src/zz/`: A synthetic excuse."],
      ["- a `POST` export: ", "- a `PUT` export: "],
      ["- A synthetic limit.", "- A synthetic bound."],
      ["- `src/zz.ts`: A synthetic reason.", "- `src/zz.ts`: A synthetic excuse."],
    ]) {
      expect(base).toContain(from);
      const text = base.replace(from, to);
      expect(dataLineCounts(splitActionMap(text).data)).toEqual(expectedCounts(SYNTHETIC));
      expect(splitActionMap(text).data).not.toEqual(expectedDataLines(SYNTHETIC));
    }
  });
});

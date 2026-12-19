import { PROPOSAL_KINDS } from "@/domains/agents/proposal";

import type { ActionRow, OutsideEntry, TransportUser } from "./agent-action-map.data";

export type ActionMapData = Readonly<{
  /** The coverage section's opening paragraph: what the check is for and what it is not. */
  scope: readonly string[];
  rows: readonly ActionRow[];
  notCovered: readonly string[];
  outsideTheMap: readonly OutsideEntry[];
  proposalTransportUsers: readonly TransportUser[];
}>;

function serverActionSentence(rows: readonly ActionRow[]): string {
  const n = rows.filter((r) => r.method === "server action").length;
  return n === 0 ? "  No row in the table has method `server action` today." : `  ${n} such ${n === 1 ? "row is" : "rows are"} in the table.`;
}

const NUMBER_WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const andList = (items: readonly string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const folderOf = (handler: string) => `\`${handler.split("/").slice(-2, -1)[0]}\``;

function readInEffectSentence(rows: readonly ActionRow[]): string {
  const read = rows.filter((r) => r.readInEffect === true);
  if (read.length === 0) return "  No listed route is read in effect.";
  const count = NUMBER_WORDS[read.length] ?? String(read.length);
  const methods = [...new Set(read.map((r) => r.method))];
  const one = read.length === 1;
  const subject = methods.length === 1
    ? `${count} \`${methods[0]}\` route${one ? "" : "s"} (${andList(read.map((r) => folderOf(r.handler)))})`
    : `${count} routes (${andList(read.map((r) => `${folderOf(r.handler)} \`${r.method}\``))})`;
  return `  ${subject} ${one ? "is" : "are"} read in effect but ${one ? "is" : "are"} listed, because method alone cannot tell.`;
}

const cell = (text: string) => (text === "" ? "" : text.split("|").join("\\|"));

/** The whole of docs/agent/action-map.md, as a pure function of the data. */
export function renderActionMap(data: ActionMapData): string {
  const yes = data.rows.filter((r) => r.assistantCanPropose).length;
  const lines: string[] = [
    "# Pilot action map",
    "",
    `Assistant can propose: ${yes} of ${data.rows.length} write actions.`,
    "",
    "One row for each write method of each write route file, and one `server action` row for each server action file,",
    'that the checks below find under `src/` outside the exclusions in "Outside the map". Each row is marked',
    '"assistant can propose: yes" or "no". This file is generated from',
    "`src/test/contracts/agent-action-map.data.ts` by `src/test/contracts/agent-action-map.render.ts`,",
    "and the contract test in `src/test/contracts/agent-action-map.test.ts` fails when it differs from the render",
    "or when one of the checks below finds that the data and the source tree disagree. Do not edit it by hand: change the data, then run",
    "`bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/contracts/agent-action-map.test.ts -u` to update it. CI runs the test on every pull request.",
    "",
    "## What counts as a write",
    "",
    ...data.scope,
    "",
    "Coverage is decided by file, never by URL. The test walks every file under `src/`, in every folder (route groups,",
    "dynamic and catch-all segments, parallel-route slots and `node_modules` folders included), and skips only test files:",
    "`*.test.*`, `*.spec.*` and files under a `__tests__` folder. A symbolic link under `src/` outside a `__tests__` folder fails the test.",
    "",
    "- Route files: a file under `src/app` named `route.ts`, `route.tsx`, `route.js`, `route.jsx` or `route.mjs` is a write file",
    "  when its text matches one of these markers: `POST`, `PUT`, `PATCH` or `DELETE` as a whole upper-case word anywhere",
    "  (a comment counts); `export`, optional white space and `*`; `export`, optional white space, an optional `type`, a",
    "  `{ ... }` list and `from`; a backslash and `u` followed by a hex digit or `{` (`\\u`); or `module.exports`, `exports`",
    "  followed by `.` or `[`, or `require(`, with optional white space around the `.` of `module.exports` and before the `.`, the `[` or the `(` of the others.",
    "  A write route file that has any row, and any route file a method row names, needs one row for each write method the",
    "  shared route inventory (`scripts/generate-api-route-inventory.mjs`, gated by `pnpm verify:api-contract`) reports for it,",
    "  and no row for another method. A write route file rowed only as a `server action` therefore fails when the inventory",
    "  reports a write method for it.",
    "  A write route file whose markers match but for which the inventory reports no write method (a `GET` route that names",
    "  `POST` in a comment or a `fetch` call) is cleared as follows. A `route.ts` under `src/app/api`, the only files the inventory",
    "  reads, is cleared by a `server action` row when it holds a server action, or by an exclusion that names the file exactly.",
    "  Any other write route file (another name such as `route.tsx` or `route.js`, or a `route.ts` outside `src/app/api`) is cleared",
    "  only by an exclusion that names the file exactly, with a reason; a `server action` row alone leaves it failing.",
    "  An exclusion that names a `route.ts` under `src/app/api` with a reported write method fails. That check runs only for those",
    "  files: an exclusion of another route file is trusted on its reason. An exclusion that names a file never covers another route",
    "  file, a sibling or a child.",
    readInEffectSentence(data.rows),
    "- Server actions: a file under `src/`, of any extension, is a server action file when its text holds the words",
    "  use server, with one space between them and a quote character directly on each side: a double quote, a single quote",
    "  or a backtick, and the two need not match. A comment or a string counts, not only a directive.",
    "  Each such file in the map needs a row with method `server action`. A file that is both a write route file and a server",
    "  action file needs both: a row for each write method and a `server action` row.",
    serverActionSentence(data.rows),
    "",
    "## The \"assistant can propose\" column",
    "",
    "`yes` means the assistant creates a proposal row through this action, which a person then confirms, rejects or undoes.",
    "The answer is declared in the data, with the proposal kinds the action creates, and reviewed by a person.",
    `A yes row must name at least one kind, a no row none, and every kind in \`PROPOSAL_KINDS\` (${PROPOSAL_KINDS.map((k) => `\`${k}\``).join(", ")}) must be named by some yes row.`,
    "",
    `Today ${yes} routes create a proposal: \`agent/proposals\` (the direct channel) and \`agent/turn\` (a conversation turn that ends in at most one proposal).`,
    "`agent/turn` is not in the route policy on main (`src/lib/pilot/route-policy.ts`), so it answers 404 until that policy entry lands.",
    "The receiving route is a person's direct commit, so it is `no`. `confirm`, `reject` and `undo` are person actions on a proposal and are `no`.",
    "",
    "## Write actions",
    "",
    "| Action | Handler file | Method | Changes | Calls | Triggered from | Assistant can propose | Kinds | Note |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...data.rows.map((r) =>
      `| ${[
        cell(r.action), `\`${r.handler}\``, r.method, r.changes.join(", "), cell(r.domainFunction), cell(r.pages),
        r.assistantCanPropose ? "yes" : "no", r.kinds.map((k) => `\`${k}\``).join(", "), cell(r.note),
      ].join(" | ")} |`),
    "",
    "## Outside the map",
    "",
    `Every write file is a row above or sits under exactly one of these ${data.outsideTheMap.length} exclusions, never both.`,
    "An exclusion that ends in `/` is a folder and covers every file under it; any other exclusion names one file and covers only that file.",
    "An exclusion that covers no write file fails the test, and so does a write file in neither place.",
    "",
    ...data.outsideTheMap.map((o) => `- \`${o.prefix}\`: ${o.reason}`),
    "",
    "## Not covered",
    "",
    ...data.notCovered.map((n) => `- ${n}`),
    "",
    "## Files that name a proposal transport marker",
    "",
    "Every non-test file under `src/` whose text holds a proposal transport marker, as a literal name, must be listed here,",
    "and every listed file must still hold one. A new file that names a marker fails the test until a person lists it with a",
    'reason. A path to a proposal that names no marker is not seen (see "Not covered").',
    "",
    ...data.proposalTransportUsers.map((u) => `- \`${u.file}\`: ${u.reason}`),
    "",
  ];
  return lines.join("\n");
}

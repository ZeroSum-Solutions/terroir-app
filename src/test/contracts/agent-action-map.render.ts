import { PROPOSAL_KINDS } from "@/domains/agents/proposal";

import type { ActionRow, OutsideEntry, TransportUser } from "./agent-action-map.data";

export type ActionMapData = Readonly<{
  rows: readonly ActionRow[];
  notCovered: readonly string[];
  outsideTheMap: readonly OutsideEntry[];
  proposalTransportUsers: readonly TransportUser[];
}>;

function serverActionSentence(rows: readonly ActionRow[]): string {
  const n = rows.filter((r) => r.method === "server action").length;
  return n === 0 ? "  None exist on main today, so the table has no such row." : `  ${n} such ${n === 1 ? "row is" : "rows are"} in the table.`;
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
    "Every write the pilot pages and the pilot API routes make, one row each, marked",
    '"assistant can propose: yes" or "no". This file is generated from',
    "`src/test/contracts/agent-action-map.data.ts` by `src/test/contracts/agent-action-map.render.ts`,",
    "and the contract test in `src/test/contracts/agent-action-map.test.ts` fails when it differs from the render",
    "or when the data and the source tree disagree. Do not edit it by hand: change the data, then run",
    "`bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/contracts/agent-action-map.test.ts -u` to update it. CI runs the test on every pull request.",
    "",
    "## What counts as a write",
    "",
    "Coverage is decided by file, never by URL. The test walks every file under `src/`, in every folder (route groups,",
    "dynamic and catch-all segments, parallel-route slots and `node_modules` folders included), and skips only test files:",
    "`*.test.*`, `*.spec.*` and files under a `__tests__` folder. A symbolic link under `src/` fails the test.",
    "",
    "- Route files: a file under `src/app` named `route.ts`, `route.tsx`, `route.js`, `route.jsx` or `route.mjs` is a write file",
    "  when its text names `POST`, `PUT`, `PATCH` or `DELETE` as a word (a comment counts), holds an `export *` or an",
    "  `export { ... } from` re-export, an identifier escape (`\\u`), or a CommonJS `module.exports`, `exports.` or `require(`.",
    "  A rowed route file's methods must equal the write methods the shared route inventory",
    "  (`scripts/generate-api-route-inventory.mjs`, gated by `pnpm verify:api-contract`) reports for it.",
    readInEffectSentence(data.rows),
    "- Server actions: any file under `src/`, of any extension, whose text holds the `\"use server\"` directive in any quote style",
    "  (double, single or backtick).",
    "  Each such file in the map has one row with method `server action`.",
    serverActionSentence(data.rows),
    "",
    "## The \"assistant can propose\" column",
    "",
    "`yes` means the assistant creates a proposal row through this action, which a person then confirms, rejects or undoes.",
    "The answer is declared in the data, with the proposal kinds the action creates, and reviewed by a person.",
    `A yes row must name at least one kind, a no row none, and every kind in \`PROPOSAL_KINDS\` (${PROPOSAL_KINDS.map((k) => `\`${k}\``).join(", ")}) must be named by some yes row.`,
    "",
    `Today ${yes} routes create a proposal: \`agent/proposals\` (the direct channel) and \`agent/turn\` (a conversation turn that ends in at most one proposal).`,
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
    `Every write file is a row above or sits under exactly one of these ${data.outsideTheMap.length} folders, never both.`,
    "A folder that holds no write file fails the test, and so does a write file in neither place.",
    "",
    ...data.outsideTheMap.map((o) => `- \`${o.prefix}\`: ${o.reason}`),
    "",
    "## Not covered",
    "",
    ...data.notCovered.map((n) => `- ${n}`),
    "",
    "## Files that name a proposal transport marker",
    "",
    "Every non-test file under `src/` whose text holds a proposal transport marker must be listed here, and every listed file",
    "must still hold one. A new path to a proposal fails the test until a person decides its row.",
    "",
    ...data.proposalTransportUsers.map((u) => `- \`${u.file}\`: ${u.reason}`),
    "",
  ];
  return lines.join("\n");
}

import { PROPOSAL_KINDS } from "@/domains/agents/proposal";

import type { ActionRow, TransportUser } from "./agent-action-map.data";

export type ActionMapData = Readonly<{
  rows: readonly ActionRow[];
  notCovered: readonly string[];
  proposalTransportUsers: readonly TransportUser[];
}>;

function serverActionSentence(rows: readonly ActionRow[]): string {
  const n = rows.filter((r) => r.method === "server action").length;
  return n === 0 ? "  None exist on main today, so the table has no such row." : `  ${n} such ${n === 1 ? "row is" : "rows are"} in the table.`;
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
    "- Routes: every `POST`, `PUT`, `PATCH` or `DELETE` that the repo's own route inventory",
    "  (`scripts/generate-api-route-inventory.mjs`, gated by `pnpm verify:api-contract`) reports for a URL at or under",
    "  `/api/pilot` (including a dynamic segment right after `/api`, which could serve it), or for a file under `src/app/api/pilot/`.",
    "  The inventory is run on `src/app/api` and on each `api` folder under route groups, such as `src/app/(group)/api`. `GET`-only routes are reads and are not listed.",
    "  Two `POST` routes (advice and recheck) are read in effect but are listed, because method alone cannot tell.",
    "- Server actions: any file under `src/app/pilot/**`, of any extension, whose text holds a `\"use server\"`",
    "  directive anywhere. Each such file has one row with method `server action`. Test files (`*.test.*`, `*.spec.*`)",
    "  and `__tests__` folders are skipped, and a symbolic link under `src/app/pilot` fails the test.",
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

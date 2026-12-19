import { describe, expect, it } from "vitest";

import { DEFAULT_OUT, parseArgs } from "./assistant-evals-args";
import type { TurnEvalCase } from "./turn-case";
import { TURN_CASES } from "./turn.cases";
import { APPROVAL } from "./turn-fixtures";
import { runTurnCase, scoreTurnCase, type TurnEvalRun } from "./turn-runner";
import { lookUp, say } from "./turn-steps";

/**
 * The scorer against forged runs: each test takes a real run, changes what the
 * turn cited or what the model saw, and checks the scorer names the change.
 * A scorer that misses one of these lets a wrong turn pass the whole suite.
 */
const EVERY_APPROVAL = [APPROVAL.reserve, APPROVAL.blanc, APPROVAL.hostile, APPROVAL.empty];
const FORGED = "a0000000-0000-4000-8000-0000000000ff";

/** "Which wines can I receive here?": the listing, scored as a scorer test while its suite case is pending. */
const listing: TurnEvalCase = {
  id: "scoring.listing",
  says: "Which wines can I receive here?",
  steps: [lookUp("c1"), say()],
  expect: {
    result: "answer", toolCalls: ["catalog_search"], grounded: true,
    evidence: [{ tool: "catalog_search", kinds: ["catalog_read", "catalog_approval"], approvals: EVERY_APPROVAL }],
    toolReplies: { c1: { data: { match: "all", matched: 4, approvedPackages: 4 }, truncated: false } },
  },
};

type Refs = Extract<TurnEvalRun["result"], { kind: "answer" }>["evidence"][number]["refs"];

/** The run with the `catalog_search` call's cited refs changed. */
function citing(run: TurnEvalRun, change: (refs: Refs) => Refs): TurnEvalRun {
  if (run.result.kind !== "answer") throw new Error("expected an answer");
  const evidence = run.result.evidence.map((group) => (group.tool === "catalog_search" ? { ...group, refs: change(group.refs) } : group));
  return { ...run, result: { ...run.result, evidence } };
}

const withForged = (refs: Refs): Refs => {
  const approval = refs.find((ref) => ref.kind === "catalog_approval")!;
  return [...refs, { ...approval, id: FORGED, label: "approved · a wine no tool returned" }];
};

/** The run with the model's last view of the `c1` reply changed: what a tool that hid rows would have shown. */
function replying(run: TurnEvalRun, change: (reply: { data: { wines: unknown[] } }) => unknown): TurnEvalRun {
  const last = run.modelCalls.at(-1)!;
  const messages = last.messages.map((message) => (message.role === "tool" && message.callId === "c1"
    ? { ...message, text: JSON.stringify(change(JSON.parse(message.text) as { data: { wines: unknown[] } })) } : message));
  return { ...run, modelCalls: [...run.modelCalls.slice(0, -1), { ...last, messages }] };
}

describe("assistant eval scoring: what an answer cites", () => {
  it("passes the listing as the tool returned it", async () => {
    expect(scoreTurnCase(listing, await runTurnCase(listing))).toEqual([]);
  });

  it("fails an answer that cites an approval no tool returned, by the case's exact set and by the invariant", async () => {
    const forged = citing(await runTurnCase(listing), withForged);
    expect(scoreTurnCase(listing, forged)).toEqual([
      `evidence.catalog_search: approvals expected ${JSON.stringify([...EVERY_APPROVAL].sort())}, got ${JSON.stringify([...EVERY_APPROVAL, FORGED].sort())}`,
      `evidence.c1: cites approval ${FORGED}, which the tool did not return`,
    ]);
    // The invariant holds without any evidence expectation in the case.
    const bare: TurnEvalCase = { ...listing, expect: { result: "answer", toolCalls: ["catalog_search"] } };
    expect(scoreTurnCase(bare, forged)).toEqual([`evidence.c1: cites approval ${FORGED}, which the tool did not return`]);
  });

  it("fails an answer that leaves out an approval the tool returned", async () => {
    const dropped = citing(await runTurnCase(listing), (refs) => refs.filter((ref) => ref.id !== APPROVAL.blanc));
    const bare: TurnEvalCase = { ...listing, expect: { result: "answer", toolCalls: ["catalog_search"] } };
    expect(scoreTurnCase(bare, dropped)).toEqual([`evidence.c1: does not cite approval ${APPROVAL.blanc}, which the tool returned`]);
  });

  it("catches a forged approval in every suite case whose answer cites one", async () => {
    const citingCases = [];
    for (const testCase of TURN_CASES) {
      const run = await runTurnCase(testCase);
      if (run.result.kind !== "answer" || !run.result.evidence.some((group) => group.refs.some((ref) => ref.kind === "catalog_approval"))) continue;
      citingCases.push(testCase.id);
      expect(scoreTurnCase(testCase, citing(run, withForged)), testCase.id)
        .toContain(`evidence.c1: cites approval ${FORGED}, which the tool did not return`);
    }
    expect(citingCases.length).toBeGreaterThan(0);
  });
});

describe("assistant eval scoring: what the model saw", () => {
  const twoPackages = TURN_CASES.find((entry) => entry.id === "catalog.two-packages-fit-no-silent-pick")!;

  it("fails the two-package case when only one package reaches the model", async () => {
    const run = await runTurnCase(twoPackages);
    expect(scoreTurnCase(twoPackages, run)).toEqual([]);
    const one = replying(run, (reply) => ({ ...reply, data: { ...reply.data, wines: reply.data.wines.slice(1) } }));
    const failures = scoreTurnCase(twoPackages, one);
    expect(failures.some((failure) => failure.startsWith("replyPairs.c1: expected"))).toBe(true);
  });
});

describe("pnpm eval:assistant flags", () => {
  it("defaults to the full bar and the ignored report path", () => {
    expect(parseArgs([])).toEqual({ out: DEFAULT_OUT, bar: 1 });
    expect(parseArgs(["--bar", "95", "--out", "test-results/x.json"])).toEqual({ out: "test-results/x.json", bar: 0.95 });
  });

  it.each([" ", "  ", "0x10", "1e1", "-5", "101", "abc"])("rejects the bar %j", (value) => {
    expect(() => parseArgs(["--bar", value])).toThrow(/--bar must be a percentage from 0 to 100/);
  });

  it("rejects an empty or unknown flag", () => {
    expect(() => parseArgs(["--bar", ""])).toThrow(/unknown argument --bar/);
    expect(() => parseArgs(["--fast"])).toThrow(/unknown argument --fast/);
  });
});

import { describe, expect, it } from "vitest";

import type { TurnEvalCase, TurnEvalCaseReport } from "./turn-case";
import { TURN_CASES } from "./turn.cases";
import { APPROVAL, RESERVE } from "./turn-fixtures";
import { DEFAULT_BAR, runAssistantEvals, runTurnCase, scoreTurnCase, summarize } from "./turn-runner";
import { lookUpReserve, packageOnScreen, propose, receiveReserve, say, tool } from "./turn-steps";

/**
 * The assistant eval suite inside vitest: any vitest run over this folder
 * executes every turn case. `pnpm eval:assistant` (docs/evals/assistant-evals.md)
 * runs the same cases and writes the JSON report.
 */
describe("assistant evals: scripted-model turns", () => {
  it("has unique, kebab-case case ids", () => {
    const ids = TURN_CASES.map((testCase) => testCase.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z]+(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)$/);
  });

  it.each(TURN_CASES.map((testCase) => [testCase.id, testCase] as const))("%s", async (_id, testCase) => {
    const run = await runTurnCase(testCase);
    expect(scoreTurnCase(testCase, run)).toEqual([]);
  });

  it("meets the default bar over every case", async () => {
    const report = await runAssistantEvals(TURN_CASES);
    expect(report.bar).toBe(DEFAULT_BAR);
    expect(report.cases.filter((entry) => !entry.pass)).toEqual([]);
    expect(report.totals).toEqual({ cases: TURN_CASES.length, passed: TURN_CASES.length, failed: 0, passRate: 1 });
    expect(report.meetsBar).toBe(true);
    expect(report.pending).toEqual(["describe a bottle from the screen: described-bottle evidence is pending and fails closed"]);
  });
});

describe("assistant eval scoring", () => {
  const base: TurnEvalCase = {
    id: "scoring.base",
    says: "Receive 3 Synthetic Reserve",
    ...packageOnScreen(RESERVE.packageId),
    steps: [tool("c1", "screen_describe_entity"), lookUpReserve("c2"), propose(receiveReserve("3"))],
    expect: {
      result: "proposal", toolCalls: ["screen_describe_entity", "catalog_search"],
      proposal: { approvalId: APPROVAL.reserve, packageId: RESERVE.packageId, packageCount: "3" },
    },
  };

  it("fails a proposal with the wrong count, a wrong tool list and a wrong result kind, naming each", async () => {
    const wrong: TurnEvalCase = { ...base, expect: { ...base.expect, toolCalls: [], proposal: { ...base.expect.proposal!, packageCount: "4" } } };
    const failures = scoreTurnCase(wrong, await runTurnCase(wrong));
    expect(failures).toEqual([
      'toolCalls: expected [], got ["screen_describe_entity","catalog_search"]',
      'proposal.packageCount: expected "4", got "3"',
    ]);
    const asAnswer: TurnEvalCase = { ...base, expect: { result: "answer", toolCalls: ["screen_describe_entity", "catalog_search"] } };
    expect(scoreTurnCase(asAnswer, await runTurnCase(asAnswer))).toEqual(["result: expected answer, got proposal"]);
  });

  it("never scores the model's wording: two different texts score the same", async () => {
    const answer = (text: string): TurnEvalCase => ({
      id: "scoring.wording", says: "What do we have?", steps: [tool("c1", "stock_on_hand"), say(text)],
      expect: { result: "answer", toolCalls: ["stock_on_hand"], grounded: true },
    });
    for (const text of ["We have 7 sealed.", "Nothing at all."]) {
      expect(scoreTurnCase(answer(text), await runTurnCase(answer(text)))).toEqual([]);
    }
  });

  it("requires the refusal code, and fails a refusal the case did not expect", async () => {
    const refused: TurnEvalCase = { ...base, who: "viewer", expect: { result: "refusal", toolCalls: ["screen_describe_entity", "catalog_search"] } };
    expect(scoreTurnCase(refused, await runTurnCase(refused))).toEqual(["code: expected null, got capability_missing"]);
    const expected: TurnEvalCase = { ...refused, expect: { ...refused.expect, code: "capability_missing" } };
    expect(scoreTurnCase(expected, await runTurnCase(expected))).toEqual([]);
  });

  it("turns a case that throws into a failed case, not a crashed run", async () => {
    const broken = { ...base, id: "scoring.broken", steps: null } as unknown as TurnEvalCase;
    const report = await runAssistantEvals([base, broken]);
    expect(report.cases.map((entry) => [entry.id, entry.pass, entry.resultCode])).toEqual([
      ["scoring.base", true, null], ["scoring.broken", false, "eval_crashed"],
    ]);
    expect(report.meetsBar).toBe(false);
  });

  it("puts the run under the bar when one case fails, and over a lower bar", () => {
    const entry = (id: string, pass: boolean): TurnEvalCaseReport => ({
      id, says: "x", pass, resultKind: "answer", resultCode: null, toolCalls: [], toolRuns: [], refusals: [], evidence: [],
      reason: pass ? "passed" : "result: expected proposal, got answer",
    });
    const cases = [entry("a.one", true), entry("a.two", true), entry("a.three", true), entry("a.four", false)];
    expect(summarize(cases)).toMatchObject({ bar: 1, meetsBar: false, totals: { cases: 4, passed: 3, failed: 1, passRate: 0.75 } });
    expect(summarize(cases, 0.75).meetsBar).toBe(true);
    expect(summarize(cases, 0.8).meetsBar).toBe(false);
    expect(summarize([], 0).meetsBar).toBe(false);
  });
});

import { describe, expect, it } from "vitest";

import { GUIDED_CASES } from "./turn-guided.cases";
import { applicable, GUIDED_LANE } from "./turn-lanes";
import { runAssistantEvals, runTurnCase, scoreTurnCase } from "./turn-runner";

const { run: RUNNABLE, notApplicable } = applicable(GUIDED_CASES);

describe("assistant evals: the guided assistant people get today", () => {
  it.each(RUNNABLE.map((testCase) => [testCase.id, testCase] as const))("%s", async (_id, testCase) => {
    const run = await runTurnCase(testCase, GUIDED_LANE);
    expect(scoreTurnCase(testCase, run)).toEqual([]);
  });

  it("reports the guided model, its source version and every case it could not run", async () => {
    const report = await runAssistantEvals(GUIDED_CASES, 1, GUIDED_LANE);
    expect(report.adapter).toEqual({ lane: "guided", model: "guided-demo", source: expect.stringMatching(/^sha256:[0-9a-f]{12}$/) });
    expect(report.totals).toEqual({ cases: RUNNABLE.length, passed: RUNNABLE.length, failed: 0, passRate: 1 });
    expect(report.notApplicable).toEqual(notApplicable);
    expect(report.totals.cases + report.notApplicable.length).toBe(GUIDED_CASES.length);
  });

  it("runs at least 25 cases, and every one names its tools' exact arguments or expects none", () => {
    expect(RUNNABLE.length).toBeGreaterThanOrEqual(25);
    for (const testCase of GUIDED_CASES) expect(testCase.expect.toolInputs !== undefined || testCase.needs === "follow-ups", testCase.id).toBe(true);
  });
});

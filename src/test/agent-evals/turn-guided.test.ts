import { describe, expect, it } from "vitest";

import { GUIDED_CASES } from "./turn-guided.cases";
import { applicable, GUIDED_LANE } from "./turn-lanes";
import { runAssistantEvals, runTurnCase, scoreTurnCase } from "./turn-runner";

const { run: RUNNABLE, notApplicable } = applicable(GUIDED_CASES);

/**
 * What this version of the assistant must run, by name. Whether it has a
 * behaviour is read from its source, so without this list a renamed file would
 * turn cases off in silence. When the assistant learns to look up deliveries or
 * to take short answers, move those ids from the second list to the first.
 */
const MUST_RUN = [
  "stock.everything-here", "stock.one-wine", "stock.one-place", "stock.one-wine-in-two-places", "stock.one-wine-in-one-of-its-places", "stock.the-wine-on-screen",
  "stock.open-bottles", "stock.a-wine-that-is-not-here", "stock.nothing-on-record", "stock.the-read-fails", "stock.not-allowed-to-look-up-wines",
  "stock.an-instruction-shaped-name-is-a-name",
  "variance.why-are-we-short", "variance.the-package-on-screen", "variance.nothing-to-compare-yet", "variance.not-allowed-to-look-up-wines",
  "receive.wine-vintage-size-and-invoice", "receive.the-one-close-match", "receive.a-wine-with-none-on-hand", "receive.two-sizes-fit-so-nothing-is-prepared",
  "receive.the-size-picks-one-of-two", "receive.a-wine-that-is-not-approved", "receive.not-allowed-to-receive", "receive.a-case-is-not-a-bottle-count",
  "receive.an-instruction-shaped-name-is-a-name",
  "count.sealed-bottles", "count.what-is-left-in-an-open-bottle", "count.the-place-picks-one-of-two", "count.two-places-fit-so-nothing-is-prepared",
  "count.a-wine-that-is-not-here", "count.not-allowed-to-count",
  "help.an-action-it-does-not-do-changes-nothing",
];
const CANNOT_RUN_YET = [
  "deliveries.recent", "deliveries.this-week", "deliveries.nothing-came-in", "deliveries.not-allowed-to-look-up-wines",
  "followup.the-size-completes-a-receive", "followup.the-place-completes-a-count", "followup.never-mind-prepares-nothing",
];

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

  it("runs exactly the cases it must, each with its own id", () => {
    expect(RUNNABLE.map((entry) => entry.id).sort()).toEqual([...MUST_RUN].sort());
    expect(notApplicable.map((entry) => entry.id).sort()).toEqual([...CANNOT_RUN_YET].sort());
    expect(new Set([...MUST_RUN, ...CANNOT_RUN_YET]).size).toBe(GUIDED_CASES.length);
  });

  it("runs at least 25 cases, and every one names its tools' exact arguments or expects none", () => {
    expect(RUNNABLE.length).toBeGreaterThanOrEqual(25);
    for (const testCase of GUIDED_CASES) expect(testCase.expect.toolInputs !== undefined || testCase.needs === "follow-ups", testCase.id).toBe(true);
  });
});
